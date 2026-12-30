/* public/libraries/apps/settings/company.js
 * - Adds Billing tab (org-level auto top-up) with:
 *    - Enable toggle (default off)
 *    - Threshold + Top-up Amount with +/- (step 7) and manual typing
 *    - Minimums: $35 for both threshold + top-up
 *    - Requires manage_billing permission
 *    - Monthly Statement with detail modal + CSV export
 * - Keeps existing Company / Users / Reports behavior + permissions logic
 * - MOBILE RESPONSIVE: full redesign for screens <= 820px without affecting desktop
 */
(function(){
  if (!window.Portal) return;
  const { $, escapeHtml, injectCSS, postAction, hasPerm } = window.Portal.util;
  const { showToast } = window.Portal.ui;
  function languageOptions(selected, { inherit = false, translation = false, companyLocale } = {}) {
    const service = window.PlatformLanguage;
    const packs = service?.supportedLanguages || [];
    const choices = translation ? (service?.translationLanguages || []) : packs;
    const company = companyLocale || service?.companyContext?.().locale || 'en-US';
    const companyName = packs.find(pack => pack.code === company)?.label || company;
    const inherited = inherit ? `<option value="" ${!selected ? 'selected' : ''}>${escapeHtml(window.PlatformLanguage.text('settings','company_language_inherit','Use company language (' + companyName + ')',{name:companyName}))}</option>` : '';
    return inherited + choices.map(({code,label}) => `<option value="${escapeHtml(code)}" ${selected === code ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
  }
  function settingsText(key, fallback, values){
    const readable = fallback.replace(/\{count, plural, one \{([^}]+)\} other \{([^}]+)\}\}/g, (_, one, other) => (Number(values?.count) === 1 ? one : other).replace(/#/g, settingsNumber(values?.count))).replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? ''));
    return window.PlatformLanguage?.text('settings', key, readable, values) ?? readable;
  }
  function companyFormatLocale(){
    return window.PlatformLanguage?.companyContext?.().locale || window.PlatformLanguage?.locale?.() || 'en-US';
  }
  function settingsNumber(value){ return new Intl.NumberFormat(companyFormatLocale(), { maximumFractionDigits:2 }).format(Number(value) || 0); }
  function billingDomainLabel(value){
    const labels = {
      "residential": () => settingsText("fm_billing_residential", "Residential"),
      "commercial": () => settingsText("fm_billing_commercial", "Commercial"),
      "multi_family": () => settingsText("fm_billing_multi_family", "Multi-family"),
      "multifamily": () => settingsText("fm_billing_multifamily", "Multi-family"),
      "full": () => settingsText("fm_billing_full", "Full report"),
      "roof_only": () => settingsText("fm_billing_roof_only", "Roof only"),
      "roof": () => settingsText("fm_billing_roof", "Roof only"),
    };
    return labels[value]?.() ?? value;
  }
  function statementMonth(month, year){
    return new Intl.DateTimeFormat(companyFormatLocale(), {month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(year,month-1,1)));
  }
  const DEFAULT_LOGO = '/images/logo_red.png';
  const LS_KEY = 'fm_org_theme_v1';
  const DEFAULT_PRIMARY = '#d93025';
  const DEFAULT_SECONDARY = '#960000';
  const ME_EMAIL = (window.__APP && window.__APP.userEmail)
    ? String(window.__APP.userEmail).toLowerCase().trim()
    : '';
  const DEFAULT_GENERAL_REPORT_SETTINGS = {
    nfva_ratio: 300,
    // Full-house PDF: draw the dimmed house behind each wall dimension drawing (exterior_pdf.js dimensionContext).
    exterior_dimension_context: true,
    // Page orientation, 'portrait' or 'landscape' (pdf.js resolvePdfOrientation): roof reports, then Full Exterior reports.
    report_orientation: 'portrait',
    exterior_report_orientation: 'landscape',
  };
  // Report toggles stored in report_settings.general (the full report) rather than .customer.
  const GENERAL_REPORT_TOGGLES = new Set(['exterior_dimension_context', 'report_orientation', 'exterior_report_orientation']);
  // Toggles whose stored value is not a boolean: [value when on, value when off].
  const REPORT_TOGGLE_VALUES = { report_orientation: ['landscape', 'portrait'], exterior_report_orientation: ['landscape', 'portrait'] };
  const reportToggleOn = (target, key) => REPORT_TOGGLE_VALUES[key] ? target[key] === REPORT_TOGGLE_VALUES[key][0] : !!target[key];
  const DEFAULT_CUSTOMER_REPORT_SETTINGS = {
    cover_show_customer: true,
    cover_show_squares: true,
    cover_show_waste: true,
    cover_show_breakdown: true,
    cover_show_pitch: true,
    cover_show_facets: true,
    page_top_view: true,
    page_3d: true,
    page_pitch: true,
    page_area: true,
    page_layers: true,
    page_summary: true,
    page_materials: true,
    page_ventilation: true,
    page_gutters: false,
    page_notes: true,
    // Full Exterior pages of the customer PDF (pdf.js customerExteriorPages); the internal PDF keeps every page.
    ext_page_summary: true,
    ext_page_elevations: false,
    ext_page_dimensions: false,
    ext_page_openings: false,
    ext_page_quantities: false,
    ext_page_allowances: false,
    ext_page_notes: false
  };
  // Billing constants
  const BILL_MIN = 35;   // dollars
  const BILL_STEP = 10;  // dollars
  const BILL_DEFAULT_THRESHOLD = 50;
  const BILL_DEFAULT_TOPUP = 100;
  function currentOrgId(){
    return String(window.__APP?.userOrgId || state?.id || '').trim();
  }
  function currentBranchId(){
    return String(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default').trim() || 'default';
  }
  const workforceArray = (value) => Array.isArray(value) ? value : [];
  const workforceObject = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const workforceText = (...values) => {
    for (const value of values) {
      const text = String(value ?? '').trim();
      if (text) return text;
    }
    return '';
  };
  const workforceUniqueIds = (value) => [...new Set(workforceArray(value).map((item) => workforceText(item?.id, item?.role_id, item)).filter(Boolean))];
  function normalizeWorkforceTerminology(value = {}){
    const source = workforceObject(value);
    const group = workforceObject(source.resource_group || source.group);
    const member = workforceObject(source.resource_group_member || source.worker || source.member);
    const connection = workforceObject(source.organization_connection || source.connection);
    const labels = {
      resource_group_singular: workforceText(source.resource_group_singular, group.singular, 'Crew'),
      resource_group_plural: workforceText(source.resource_group_plural, group.plural, 'Crews'),
      worker_singular: workforceText(source.worker_singular, member.singular, 'Crew Member'),
      worker_plural: workforceText(source.worker_plural, member.plural, 'Crew Members'),
      organization_connection_singular: workforceText(source.organization_connection_singular, connection.singular, 'Subcontractor'),
      organization_connection_plural: workforceText(source.organization_connection_plural, connection.plural, 'Subcontractors')
    };
    return Object.fromEntries(Object.entries(labels).map(([key,fallback]) => [key, window.PlatformTerminology?.get?.(`workforce.${key}`, fallback) || fallback]));
  }
  function platformUserFromDocument(doc){
    if (window.PlatformAPI?.users?.normalize) return window.PlatformAPI.users.normalize(doc || {});
    const data = doc?.data && typeof doc.data === 'object' ? doc.data : (doc || {});
    const orgPermissions = data.org_permissions && typeof data.org_permissions === 'object' ? data.org_permissions : {};
    const level = orgPermissions.level || data.org_permission_level || data.permission_level || data.role || 'viewer';
    const items = orgPermissions.items || data.permissions || {};
    return {
      id: doc?.id || data.id || '',
      ...data,
      org_permissions: { level, items },
      org_permission_level: level,
      disabled: data.disabled === true || data.status === 'disabled'
    };
  }
  let state = null;
  const viewState = {
    activeTab: '',
    usersSubtab: 'people'
  };
  let msState = {
    month: new Date().getMonth() + 1,
    year: new Date().getFullYear(),
    loading: false,
    data: null,
    cache: {},
  };
  function clampHex(hex, fallback){
    let h = String(hex || '').trim().toUpperCase();
    if (!h) return fallback;
    if (!h.startsWith('#')) h = '#'+h;
    if (!/^#[0-9A-F]{6}$/.test(h)) return fallback;
    return h;
  }
  function hexToRgbCSV(hex){
    try{
      const h = clampHex(hex, DEFAULT_PRIMARY).slice(1);
      const r = parseInt(h.slice(0,2),16);
      const g = parseInt(h.slice(2,4),16);
      const b = parseInt(h.slice(4,6),16);
      return `${r},${g},${b}`;
    }catch(e){
      return '217,48,37';
    }
  }
  function darken(hex, amt=0.16){
    try{
      const h = clampHex(hex, DEFAULT_PRIMARY).slice(1);
      const r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
      const d = (n)=>Math.max(0,Math.min(255,Math.round(n*(1-amt)))).toString(16).padStart(2,'0').toUpperCase();
      return '#'+d(r)+d(g)+d(b);
    }catch(e){
      return '#b0261e';
    }
  }
  // The brand kit's one rule for the supporting colors, so this page and the Brand tab show the same six.
  function normalizeBrandPalette(value, primary, secondary){
    return window.PlatformBrandKit.palette(clampHex(primary, DEFAULT_PRIMARY), clampHex(secondary, DEFAULT_SECONDARY), value);
  }
  function normalizeLogoDisplay(value){
    const input = value && typeof value === 'object' ? value : {};
    return {
      background_color: clampHex(input.background_color || input.backgroundColor, '#FFFFFF'),
      shape: input.shape === 'circle' ? 'circle' : 'square',
      rounded_corners: input.rounded_corners !== false && input.roundedCorners !== false
    };
  }
  /* The theme cache is shared by every account in this browser, so it carries its organization and is read only for it. */
  function cacheTheme(theme){
    try{ localStorage.setItem(LS_KEY, JSON.stringify({ ...(theme || {}), orgId: currentOrgId(), branchId: String(window.__APP?.userBranchId || 'default').trim() || 'default' })); }catch(e){}
  }
  function readCachedTheme(){
    try{
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object') return null;
      if (String(obj.orgId || '') !== currentOrgId()) return null;
      return obj;
    }catch(e){ return null; }
  }
  function currentThemeSnapshot(){
    const theme = window.Portal?.currentTheme || window.__APP?.theme || null;
    if (!theme || typeof theme !== 'object') return null;
    const logo = String(theme.logo || theme.logo_url || '').trim();
    return {
      name: String(theme.name || theme.companyName || '').trim(),
      logo: logo && logo !== DEFAULT_LOGO ? logo : null,
      primary: theme.primary || theme.accent || null,
      secondary: theme.secondary || null
    };
  }
  function companyLogoForSave(){
    const logo = String(state?.logo || '').trim();
    return logo && logo !== DEFAULT_LOGO ? logo : null;
  }
  function portalAssetUrl(url){
    const raw = String(url || '').trim();
    if (!raw) return '';
    if (/^(https?:|blob:|data:)/i.test(raw)) return raw;
    if (raw.startsWith('/v1/')) {
      try {
        const configured = String(window.__APP?.platformApiBase || '').trim().replace(/\/+$/, '');
        const host = String(location.hostname || '').toLowerCase();
        const base = configured || (host === '127.0.0.1' || host === 'localhost'
          ? ''
          : `${location.origin}/v1/platform`);
        if (!base) return '';
        return new URL(raw, base).href;
      } catch(e) {
        return raw;
      }
    }
    if (raw.startsWith('/')) return raw;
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
  function logoFromBranding(branding, orgId = currentOrgId()){
    const b = branding && typeof branding === 'object' ? branding : {};
    const canonicalLogo = String(b.logo || '').trim();
    if (canonicalLogo === DEFAULT_LOGO) return '';
    if (/^(https?:|blob:|data:|\/v1\/)/i.test(canonicalLogo)) return portalAssetUrl(canonicalLogo);
    const direct = b.logo_node_url || b.logoNodeUrl || b.logo_url || b.logoUrl || b.companyLogo || b.brandLogo;
    if (direct) {
      const directLogo = String(direct).trim();
      return directLogo === DEFAULT_LOGO ? '' : directLogo;
    }
    const mediaId = b.logo_media_id || b.logoMediaId || b.logo_media || b.logoMedia;
    if (mediaId && orgId && window.PlatformAPI?.media?.fileUrl) return window.PlatformAPI.media.fileUrl(orgId, mediaId, 'original');
    return canonicalLogo;
  }
  function isLegacyOrgLogo(url){
    const raw = String(url || '').trim();
    return /(^|\/)organizations\/[^/?#]+\/logo\.png(?:[?#].*)?$/i.test(raw);
  }
  function shouldReplaceLogo(currentLogo, candidateLogo){
    const current = String(currentLogo || '').trim();
    const candidate = String(candidateLogo || '').trim();
    if (!candidate) return false;
    if (!current) return true;
    if (isLegacyOrgLogo(candidate) && (current.includes('/v1/platform/') || /^https?:\/\//i.test(current) || current.startsWith('/v1/'))) return false;
    return true;
  }
  function withoutCacheBust(value){
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw, location.href);
      parsed.searchParams.delete('v');
      return parsed.href;
    } catch(e) {
      return raw.replace(/([?&])v=[^&#]*(&?)/, (match, prefix, suffix) => suffix ? prefix : '');
    }
  }
  function setImgSmart(imgEl, url, { forceBust=false, bustKey=0 } = {}){
    if (!imgEl) return;
    const requested = String(url || '').trim();
    const isShellLogo = imgEl.id === 'companyLogoImg' || imgEl.id === 'mobLogoImg';
    const useDefaultSidebarLogo = requested === DEFAULT_LOGO && isShellLogo;
    const base = useDefaultSidebarLogo ? DEFAULT_LOGO : portalAssetUrl(requested);
    imgEl.onerror = null;
    if (isShellLogo) {
      document.querySelector('.logo-area')?.classList.toggle('default-firstmeasure-logo', useDefaultSidebarLogo);
      document.querySelector('.mobile-topbar .mob-logo')?.classList.toggle('default-firstmeasure-logo', useDefaultSidebarLogo);
    }
    if (!base) {
      imgEl.removeAttribute('src');
      imgEl.style.display = 'none';
      imgEl.removeAttribute('data-last-url');
      return;
    }
    if (useDefaultSidebarLogo) {
      imgEl.removeAttribute('src');
      imgEl.setAttribute('data-last-url', DEFAULT_LOGO);
      imgEl.style.display = 'none';
      return;
    }
    imgEl.onerror = function(){
      imgEl.removeAttribute('src');
      imgEl.style.display = 'none';
    };
    const finalUrl = forceBust && bustKey
      ? (base + (base.includes('?') ? '&' : '?') + 'v=' + String(bustKey))
      : base;
    if (!forceBust && withoutCacheBust(imgEl.src) === withoutCacheBust(base)) {
      imgEl.setAttribute('data-last-url', imgEl.src || base);
      imgEl.style.display = 'block';
      return;
    }
    if (imgEl.getAttribute('data-last-url') === finalUrl) return;
    imgEl.setAttribute('data-last-url', finalUrl);
    imgEl.src = finalUrl;
    imgEl.style.display = 'block';
  }
  function applyCssVars(primary, secondary){
      const p = clampHex(primary, DEFAULT_PRIMARY);
      const s = clampHex(secondary, DEFAULT_SECONDARY);
      document.documentElement.style.setProperty('--primary', p);
      document.documentElement.style.setProperty('--primary-rgb', hexToRgbCSV(p));
      document.documentElement.style.setProperty('--primary-dark', darken(p, 0.16));
      document.documentElement.style.setProperty('--secondary', s);
      // Keep contrast vars in sync during live preview
      const tc = window.__themeContrast;
      if (tc) {
        const onP = tc.contrastTextFor(p);
        document.documentElement.style.setProperty('--on-primary', onP);
        document.documentElement.style.setProperty('--on-primary-rgb', tc.hexToRgbCSV(onP));
        document.documentElement.style.setProperty('--primary-readable', tc.readableOnWhite(p));
      }
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', p);
  }

  function mergeGeneralReportSettings(rs){
    const out = Object.assign({}, DEFAULT_GENERAL_REPORT_SETTINGS);
    if (rs && typeof rs === 'object'){
      if ('nfva_ratio' in rs) out.nfva_ratio = rs.nfva_ratio;
      if ('exterior_dimension_context' in rs) out.exterior_dimension_context = rs.exterior_dimension_context !== false;
      if ('report_orientation' in rs) out.report_orientation = rs.report_orientation === 'landscape' ? 'landscape' : 'portrait';
      if ('exterior_report_orientation' in rs) out.exterior_report_orientation = rs.exterior_report_orientation === 'portrait' ? 'portrait' : 'landscape';
    }
    out.nfva_ratio = Math.max(1, Math.min(1000, parseInt(out.nfva_ratio, 10) || DEFAULT_GENERAL_REPORT_SETTINGS.nfva_ratio));
    return out;
  }
  function mergeCustomerReportSettings(rs){
    const out = Object.assign({}, DEFAULT_CUSTOMER_REPORT_SETTINGS);
    if (rs && typeof rs === 'object'){
      for (const k of Object.keys(out)){
        if (k in rs) out[k] = rs[k];
      }
    }
    for (const k of Object.keys(out)) out[k] = !!out[k];
    return out;
  }
  function normLevel(u){
    const lvl = (u && u.org_permissions && u.org_permissions.level) ? u.org_permissions.level : 'viewer';
    const level = String(lvl || 'viewer').toLowerCase().trim();
    return level === 'owner' ? 'super_admin' : level;
  }
  function normEmail(u){
    return String(u?.email || '').toLowerCase().trim();
  }
  function safeInt(v, fallback=0){
    const n = parseInt(String(v ?? '').replace(/[^\d\-]/g,''), 10);
    return Number.isFinite(n) ? n : fallback;
  }
  function clampMoney(v, min){
    const n = safeInt(v, min);
    return Math.max(min, n);
  }
  function moneySettingOrDefault(obj, key, fallback){
    if (!obj || typeof obj !== 'object' || !Object.prototype.hasOwnProperty.call(obj, key)) return fallback;
    return clampMoney(obj[key], BILL_MIN);
  }
  async function billingFetchHistory(limit = 200){
    const orgId = currentOrgId();
    if (orgId && window.PlatformAPI?.credits?.ledger) {
      try {
        const result = await window.PlatformAPI.credits.ledger(orgId, { limit });
        return { ok:true, events: [], ledger: result.ledger || result.events || [] };
      } catch(e) {
        // Fall back to the PHP bridge while the Platform credits API is being reshaped.
      }
    }
    const { data } = await postAction('org_billing_history_my', { limit: String(limit|0) });
    if (!data || !data.success) return { ok:false, error: data?.error || 'Could not load billing history' };
    return { ok:true, events: data.events || [], ledger: data.ledger || [] };
  }
  // **** Monthly Statement API ----
  async function fetchMonthlyStatement(month, year){
    const { data } = await postAction('org_monthly_statement', {
      month: String(month|0),
      year: String(year|0)
    });
    if (!data || !data.success) return { ok:false, error: data?.error || 'Could not load statement' };
    return {
      ok: true,
      month: data.month,
      year: data.year,
      month_label: data.month_label || '',
      transactions: data.transactions || data.ledger || [],
      ledger: data.ledger || data.transactions || [],
      orders: data.orders || [],
      total_transactions: data.total_transactions || 0,
      total_orders: data.total_orders || 0,
      total_payments: data.total_payments || 0,
      total_refunds: data.total_refunds,
      refunds_in: data.refunds_in,
      total_in: data.total_in || 0,
      total_out: data.total_out || 0,
      net_change: data.net_change || 0,
      total_spent: data.total_spent || 0,
      by_type: data.by_type || {}
    };
  }
  // ---------------- Org API ----------------
  function normalizeOrganizationBusinessAddress(value = {}){
    const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const address = {
      address1: String(raw.address1 || raw.address_1 || raw.line1 || raw.street || '').trim(),
      address2: String(raw.address2 || raw.address_2 || raw.line2 || '').trim(),
      city: String(raw.city || raw.locality || '').trim(),
      state: String(raw.state || raw.region || raw.province || '').trim(),
      postal_code: String(raw.postal_code || raw.postalCode || raw.zip || raw.zip_code || '').trim(),
      country: String(raw.country || raw.country_code || raw.countryCode || '').trim().toUpperCase()
    };
    if (typeof value !== 'string' || !value.trim()) return address;
    const parts = value.split(/\r?\n|,/).map((part) => part.trim()).filter(Boolean);
    address.address1 = parts[0] || value.trim();
    if (parts.length >= 3) {
      let regionIndex = -1;
      let regionPostal = null;
      for (let index = parts.length - 1; index >= 2; index -= 1) {
        const match = String(parts[index] || '').match(/^(.+?)\s+([A-Z0-9][A-Z0-9 -]{2,12})$/i);
        if (match) {
          regionIndex = index;
          regionPostal = match;
          break;
        }
      }
      if (regionPostal) {
        address.state = regionPostal[1].trim();
        address.postal_code = regionPostal[2].trim();
        address.city = parts[regionIndex - 1] || '';
        address.address2 = parts.slice(1, regionIndex - 1).join(', ');
        if (parts[regionIndex + 1]) address.country = parts[regionIndex + 1].length === 2 ? parts[regionIndex + 1].toUpperCase() : parts[regionIndex + 1];
      } else {
        address.city = parts[1] || '';
        address.state = parts[2] || '';
        if (parts[3]) address.country = parts[3].length === 2 ? parts[3].toUpperCase() : parts[3];
      }
    }
    return address;
  }
  function formatOrganizationBusinessAddress(value = {}){
    const address = normalizeOrganizationBusinessAddress(value);
    const locality = [address.city, [address.state, address.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return [address.address1, address.address2, locality, address.country && address.country !== 'US' ? address.country : ''].filter(Boolean).join(', ');
  }
  function organizationBusinessAddressFromState(){
    const structured = normalizeOrganizationBusinessAddress(state?.company_business_address || {});
    if (Object.values(structured).some(Boolean)) return structured;
    return normalizeOrganizationBusinessAddress(state?.company_address || '');
  }

  // The organization's own name as last read or saved, so autosave renames the
  // organization only when the name changed (FM-300: without the rename the
  // branch kept the typed name and the organization stayed "Your Company").
  let organizationNameOnServer = null;
  async function fetchOrg(){
    const orgId = currentOrgId();
    let o = null;
    let portalState = null;
    if (orgId && window.PlatformAPI?.orgs?.portalState) {
      portalState = await window.PlatformAPI.orgs.portalState(orgId);
      const branchData = portalState?.branch?.data || {};
      const globalData = portalState?.global?.data || {};
      const organizationData = portalState?.organization?.data || {};
      o = {
        id: portalState?.organization?.id || orgId,
        name: portalState?.organization?.name || '',
        branding: {
          ...(organizationData.branding || {}),
          ...(globalData.branding || {}),
          ...(branchData.branding || {})
        },
        contact: branchData.contact || {},
        report_preferences: { ...(branchData.report_preferences || {}), ...(branchData.localization?.locale ? { report_language: branchData.localization.locale } : {}), ...(branchData.localization?.measurement_system ? { measurement_system: branchData.localization.measurement_system } : {}), pitch_notation: reportPitchNotation(branchData) },
        report_settings: branchData.report_settings || {},
        billing: portalState?.billing || globalData.billing || {}
      };
    } else {
      const { data } = await postAction('org_get_my');
      if (!data || !data.success || !data.org) return null;
      o = data.org;
    }
    const rawRS = o?.report_settings || null;
    let general = null, customer = null;
    if (rawRS && typeof rawRS === 'object' && (rawRS.general || rawRS.customer)){
      general = rawRS.general || null;
      customer = rawRS.customer || null;
    } else {
      general = { nfva_ratio: rawRS?.nfva_ratio };
      customer = rawRS;
    }
    const contact = (o?.contact && typeof o.contact === 'object') ? o.contact : {};
    const businessAddress = normalizeOrganizationBusinessAddress(contact.business_address || contact.businessAddress || contact.address);
    // Billing (optional; comes from server once you wire it)
    const billing = (o?.billing && typeof o.billing === 'object') ? o.billing : {};
    const auto = (billing?.auto_topup && typeof billing.auto_topup === 'object') ? billing.auto_topup : {};
    const stripe = (billing?.stripe && typeof billing.stripe === 'object') ? billing.stripe : {};
    const liveTheme = currentThemeSnapshot();
    const brandingColors = o?.branding?.colors || {};
    const result = {
      id: o.id,
      name: o.name || liveTheme?.name || '',
      logo: logoFromBranding(o?.branding, o.id) || liveTheme?.logo || null,
      primary: brandingColors.primary ?? brandingColors.accent ?? liveTheme?.primary ?? DEFAULT_PRIMARY,
      secondary: brandingColors.secondary ?? liveTheme?.secondary ?? DEFAULT_SECONDARY,
      palette: brandingColors.palette,
      font_family: o?.branding?.typography?.document_font_family || 'Montserrat',
      title_font: o?.branding?.typography?.display_font_family || '',
      logo_display: normalizeLogoDisplay(o?.branding?.logo_display),
      company_email: contact.email || '',
      ...(contact.email_default ? { company_email_default: contact.email } : {}),
      company_phone: contact.phone || '',
      company_website: contact.website || '',
      // The organization's country of record (FM-576): the company phone starts at its calling code.
      country: String(portalState?.country || o.country || '').toUpperCase(),
      company_address: formatOrganizationBusinessAddress(businessAddress) || (typeof contact.address === 'string' ? contact.address : ''),
      company_business_address: businessAddress,
      report_preferences: o.report_preferences || {},
      report_general: mergeGeneralReportSettings(general),
      report_customer: mergeCustomerReportSettings(customer),
      billing: {
        auto_topup: {
          enabled: !!auto.enabled,
          threshold_dollars: moneySettingOrDefault(auto, 'threshold_dollars', BILL_DEFAULT_THRESHOLD),
          topup_dollars: moneySettingOrDefault(auto, 'topup_dollars', BILL_DEFAULT_TOPUP),
        },
        stripe: {
          has_payment_method: !!stripe.has_payment_method,
          brand: stripe.brand || '',
          last4: stripe.last4 || '',
          exp_month: stripe.exp_month || '',
          exp_year: stripe.exp_year || '',
        }
      }
    };
    try {
      const orgId = String(currentOrgId() || result.id || '').trim();
      const branchId = currentBranchId();
      if (orgId && window.PlatformAPI?.branches?.get) {
        const branchResp = await window.PlatformAPI.branches.get(orgId, branchId);
        const branch = branchResp?.document?.data || branchResp?.data || {};
        result.report_preferences = { ...(branch.report_preferences || result.report_preferences), ...(branch.localization?.locale ? { report_language: branch.localization.locale } : {}), ...(branch.localization?.measurement_system ? { measurement_system: branch.localization.measurement_system } : {}), pitch_notation: reportPitchNotation(branch) };
        const branchBrand = branch?.branding || {};
        const branchColors = branchBrand?.colors || {};
        if (branch?.contact && typeof branch.contact === 'object') {
          result.company_email = branch.contact.email || result.company_email;
          result.company_phone = branch.contact.phone || result.company_phone;
          const branchAddress = normalizeOrganizationBusinessAddress(branch.contact.business_address || branch.contact.businessAddress || branch.contact.address);
          if (Object.values(branchAddress).some(Boolean)) {
            result.company_business_address = branchAddress;
            result.company_address = formatOrganizationBusinessAddress(branchAddress);
          } else if (typeof branch.contact.address === 'string' && branch.contact.address.trim()) {
            result.company_address = branch.contact.address;
          }
        }
        const branchLogo = logoFromBranding(branchBrand, orgId);
        if (shouldReplaceLogo(result.logo, branchLogo)) result.logo = branchLogo;
        if (branchColors.primary || branchColors.accent) result.primary = branchColors.primary || branchColors.accent;
        if (branchColors.secondary) result.secondary = branchColors.secondary;
        if (Array.isArray(branchColors.palette)) result.palette = branchColors.palette;
        if (branchBrand.typography?.document_font_family) result.font_family = branchBrand.typography.document_font_family;
        if (branchBrand.typography && 'display_font_family' in branchBrand.typography) result.title_font = branchBrand.typography.display_font_family || '';
        if (branchBrand.logo_display) result.logo_display = normalizeLogoDisplay(branchBrand.logo_display);
      }
      if (orgId && window.PlatformAPI?.branchModules?.get) {
        const styleModule = await window.PlatformAPI.branchModules.get(orgId, branchId, 'presentation_style');
        const styleData = styleModule?.data || {};
        const styleBrand = styleData.branding || {};
        const styleColors = styleBrand.colors || {};
        if (styleColors.primary || styleColors.accent) result.primary = styleColors.primary || styleColors.accent;
        if (styleColors.secondary) result.secondary = styleColors.secondary;
        if (Array.isArray(styleColors.palette)) result.palette = styleColors.palette;
        if (styleBrand.typography?.document_font_family) result.font_family = styleBrand.typography.document_font_family;
        if (styleBrand.typography && 'display_font_family' in styleBrand.typography) result.title_font = styleBrand.typography.display_font_family || '';
        if (styleBrand.logo_display) result.logo_display = normalizeLogoDisplay(styleBrand.logo_display);
        const styleLogo = logoFromBranding(styleBrand, orgId);
        if (shouldReplaceLogo(result.logo, styleLogo)) result.logo = styleLogo;
      }
    } catch(e) {}
    // GP-6: with no deliverable email saved, the company email is its inbox (its domain, else FirstMate Mail), never a
    // login that cannot receive mail; saving it unchanged keeps it a default (saveOrg).
    const defaultEmail = String(portalState?.contact_defaults?.email || '').trim();
    if (defaultEmail && !deliverableCompanyEmail(result.company_email)) {
      result.company_email = defaultEmail;
      result.company_email_default = defaultEmail;
    }
    result.palette = normalizeBrandPalette(result.palette, result.primary, result.secondary);
    result.font_family = result.font_family || 'Montserrat';
    result.logo_display = normalizeLogoDisplay(result.logo_display);
    if (portalState) organizationNameOnServer = String(portalState?.organization?.name || '').trim();
    return result;
  }
  // GP-6: reserved top-level names (.test, .example, .invalid, .localhost, .local) never receive mail.
  function deliverableCompanyEmail(value){
    const email = String(value || '').trim().toLowerCase();
    const domain = email.split('@')[1] || '';
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/\.(?:test|example|invalid|localhost|local)$/.test(domain);
  }
  async function saveOrg({ name, primary, secondary, palette, font_family, title_font, logo_display, company_email, company_phone, company_address, company_business_address, report_preferences }){
    const orgId = currentOrgId();
    if (!orgId) return { ok:false, error:'Missing organization.' };
    if (window.PlatformAPI?.branches?.get && window.PlatformAPI?.branches?.save) {
      // The organization name is authoritative (portal, documents, Internal
      // Customers); branch names are separate labels and are preserved.
      const organizationName = String(name ?? '').trim();
      if (organizationName && organizationName !== organizationNameOnServer) {
        try {
          if (window.PlatformAPI?.orgs?.patch) await window.PlatformAPI.orgs.patch(orgId, { name: organizationName });
          else {
            const { data } = await postAction('org_update_my', { name: organizationName });
            if (!data || !data.success) return { ok:false, error: data?.error || 'Could not save the company name.' };
          }
        } catch (e) { return { ok:false, error: e?.message || 'Could not save the company name.' }; }
        organizationNameOnServer = organizationName;
        window.PlatformBanners?.load?.();
      }
      const branchId = currentBranchId();
      const branchResp = await window.PlatformAPI.branches.get(orgId, branchId).catch(() => null);
      const branch = branchResp?.document?.data || branchResp?.data || {};
      const existingBranchLogo = String(branch.branding?.logo || '').trim();
      await window.PlatformAPI.branches.save(orgId, branchId, {
        ...branch,
        ...(window.PlatformAPI?.appFlags?.has?.("firstmeasure", "report_localization") ? { report_preferences: { ...reportPreferencesForSave(branch), measurement_system: report_preferences?.measurement_system || "imperial", report_language: report_preferences?.report_language || "en-US" }, localization: { ...localizationWithoutPitch(branch), locale: report_preferences?.report_language || "en-US", measurement_system: report_preferences?.measurement_system || "imperial" } } : {}),
        name: branch.name ?? '',
        contact: {
          ...(branch.contact || {}),
          email: company_email && company_email === state?.company_email_default ? '' : company_email ?? '',
          phone: company_phone ?? '',
          address: company_address ?? '',
          business_address: normalizeOrganizationBusinessAddress(company_business_address || company_address)
        },
        branding: {
          ...(branch.branding || {}),
          typography: { ...(branch.branding?.typography || {}), ...(font_family !== undefined ? { document_font_family:font_family || 'Montserrat', body_font_family:font_family || 'Montserrat' } : {}), ...(title_font !== undefined ? {display_font_family:title_font,heading_font_family:title_font} : {}) },
          logo: existingBranchLogo && existingBranchLogo !== DEFAULT_LOGO ? existingBranchLogo : companyLogoForSave(),
          logo_display: normalizeLogoDisplay(logo_display),
          colors: {
            ...(branch.branding?.colors || {}),
            primary: primary ?? '',
            secondary: secondary ?? '',
            accent: primary ?? '',
            palette: normalizeBrandPalette(palette, primary, secondary)
          }
        }
      }, { source: 'company_settings' });
    } else {
      const { data } = await postAction('org_update_my', {
        name: name ?? '',
        accent: primary ?? '',
        secondary: secondary ?? '',
        company_email: company_email ?? '',
        company_phone: company_phone ?? '',
        company_address: company_address ?? ''
      });
      if (!data || !data.success) return { ok:false, error: data?.error || 'Save failed' };
    }
    try {
      const branchId = currentBranchId();
      if (orgId && window.PlatformAPI?.branchModules?.get && window.PlatformAPI?.branchModules?.save) {
        const styleModule = await window.PlatformAPI.branchModules.get(orgId, branchId, 'presentation_style');
        const styleData = styleModule?.data || {};
        await window.PlatformAPI.branchModules.save(orgId, branchId, 'presentation_style', {
          ...styleData,
          companyName: name ?? styleData.companyName ?? '',
          branding: {
            ...(styleData.branding || {}),
            typography: { ...(styleData.branding?.typography || {}), ...(font_family !== undefined ? { document_font_family:font_family || 'Montserrat', body_font_family:font_family || 'Montserrat' } : {}), ...(title_font !== undefined ? {display_font_family:title_font,heading_font_family:title_font} : {}) },
            logo_display: normalizeLogoDisplay(logo_display),
            colors: {
              ...(styleData.branding?.colors || {}),
              primary: primary ?? '',
              secondary: secondary ?? '',
              accent: primary ?? '',
              palette: normalizeBrandPalette(palette, primary, secondary)
            }
          }
        }, { kind: 'branch_presentation_style', source: 'company_settings' });
      }
    } catch(e) { return { ok:false, error:e?.message || 'Could not save brand settings.' }; }
    return { ok:true };
  }
  // FM-401: roof pitch (rise over 12 or degrees) is a report preference, saved as the branch's
  // report_preferences.pitch_notation from Settings › Reports. 1M8-255 also wrote it into the company
  // localization; that copy is read only when the report preference is missing and dropped on the next save.
  function reportPitchNotation(branch){
    const value = branch?.report_preferences?.pitch_notation || branch?.localization?.pitch_notation;
    return value === 'degrees' || value === 'rise_12' ? value : undefined;
  }
  function reportPreferencesForSave(branch){
    const pitch_notation = reportPitchNotation(branch);
    return { ...(branch?.report_preferences || {}), ...(pitch_notation ? { pitch_notation } : {}) };
  }
  function localizationWithoutPitch(branch){
    const { pitch_notation, ...localization } = branch?.localization || {};
    return localization;
  }
  function reportPitchEnabled(){ return !!window.PlatformAPI?.appFlags?.has?.('firstmeasure', 'report_localization'); }
  function defaultReportPitchNotation(preferences){
    const units = preferences?.measurement_system || window.PlatformLanguage?.companyContext?.().measurement_system || (window.PlatformAPI?.appFlags?.has?.('firstmeasure', 'metric_measurements') ? 'metric' : 'imperial');
    return units === 'metric' ? 'degrees' : 'rise_12';
  }
  async function saveReportSettings({ general, customer, pitch_notation }){
    const payload = {
      general: mergeGeneralReportSettings(general),
      customer: mergeCustomerReportSettings(customer)
    };
    const orgId = currentOrgId();
    if (orgId && window.PlatformAPI?.branches?.get && window.PlatformAPI?.branches?.save) {
      const branchId = currentBranchId();
      const branchResp = await window.PlatformAPI.branches.get(orgId, branchId).catch(() => null);
      const branch = branchResp?.document?.data || branchResp?.data || {};
      await window.PlatformAPI.branches.save(orgId, branchId, {
        ...branch,
        report_settings: payload,
        ...(pitch_notation && reportPitchEnabled() ? { report_preferences: { ...reportPreferencesForSave(branch), pitch_notation }, ...(branch.localization ? { localization: localizationWithoutPitch(branch) } : {}) } : {})
      }, { source: 'company_report_settings' });
    } else {
      const { data } = await postAction('org_update_my_report_settings', {
        report_settings_json: JSON.stringify(payload)
      });
      if (!data || !data.success) return { ok:false, error: data?.error || 'Save failed' };
    }
    return { ok:true };
  }
  async function uploadLogo(file){
    const APP = window.Portal.cfg || {};
    const fd = new FormData();
    fd.append('action', 'org_upload_logo_my');
    fd.append('actor_email', window.__APP?.userEmail || '');
    fd.append('actor_name', window.__APP?.userName || '');
    fd.append('actor_org_id', window.__APP?.userOrgId || '');
    fd.append('logo', file);
    const res = await fetch(APP.serverEndpoint, { method:'POST', body: fd, credentials:'include' });
    const data = await res.json().catch(()=>null);
    // Refused when another tab switched this browser to a different account: say so instead of a bare code.
    if (data?.error === 'organization_forbidden') void window.FirstMateAccountGuard?.check?.();
    if (res.status === 413) return { ok:false, error: (globalThis.PlatformLanguage?.text("settings","logo_too_large","That image is too large. Choose a smaller file.") ?? "That image is too large. Choose a smaller file.") };
    if (!data || !data.success) return { ok:false, error: data?.message || data?.error || 'Upload failed' };
    return { ok:true, logo: data.logo || null };
  }
  // Billing actions (server hooks you'll add)
  async function billingStartSetup(){
    const { data } = await postAction('billing_autotopup_setup_start', {});
    if (!data || !data.success || !data.url) return { ok:false, error: data?.error || 'Could not start card setup' };
    return { ok:true, url: data.url };
  }
  async function billingSaveAutoTopup({ enabled, threshold_dollars, topup_dollars }){
    const billingPatch = {
      auto_topup: {
        enabled: !!enabled,
        threshold_dollars: clampMoney(threshold_dollars, BILL_MIN),
        topup_dollars: clampMoney(topup_dollars, BILL_MIN)
      }
    };
    const orgId = currentOrgId();
    if (orgId && window.PlatformAPI?.orgs?.patchGlobal) {
      const global = await window.PlatformAPI.orgs.getGlobal(orgId).catch(() => null);
      const currentBilling = global?.document?.data?.billing || {};
      await window.PlatformAPI.orgs.patchGlobal(orgId, {
        billing: {
          ...currentBilling,
          auto_topup: {
            ...(currentBilling.auto_topup || {}),
            ...billingPatch.auto_topup
          }
        }
      });
      return { ok:true, billing: { ...currentBilling, auto_topup: { ...(currentBilling.auto_topup || {}), ...billingPatch.auto_topup } } };
    }
    const { data } = await postAction('org_update_my_billing', {
      billing_json: JSON.stringify(billingPatch)
    });
    if (!data || !data.success) return { ok:false, error: data?.error || 'Save failed' };
    return { ok:true, billing: data.billing || null };
  }
  // **** Users API ----
  async function usersList(){
    const orgId = currentOrgId();
    if (orgId && window.PlatformAPI?.users?.list) {
      const result = await window.PlatformAPI.users.list(orgId);
      return { ok:true, users: result.users || [] };
    }
    const { data } = await postAction('org_users_list_my');
    if (!data || !data.success) return { ok:false, error: data?.error || 'List failed' };
    return { ok:true, users: data.users || [] };
  }
  function logoKey(url){ return (url && String(url).trim()) ? String(url).trim() : ''; }
  // Full Exterior reports are the firstmeasure.exteriors feature, as in report ordering.
  function exteriorReportsEnabled(){ return window.Portal?.capabilities?.value?.('firstmeasure.exteriors', false) === true; }
  function makeToggleBtn({ key, label, value, tip = '' }){
    return `
      <button class="rp-toggle ${value ? 'on' : 'off'}" data-key="${escapeHtml(key)}" data-val="${value ? '1' : '0'}" type="button" aria-pressed="${value ? 'true' : 'false'}"${tip ? ` data-fm-tooltip="${escapeHtml(tip)}"` : ''}>
        <span class="rp-dot"></span>
        <span class="rp-label">${escapeHtml(label)}</span>
        <span class="rp-state">${escapeHtml(value ? settingsText("fm_on", "On") : settingsText("fm_off", "Off"))}</span>
      </button>
    `;
  }
  const DEFAULT_VISIBLE_APP_FLAGS = {
    apps: ['firstmeasure'],
    mobile: [],
    platform: [],
    scheduling: ['routing', 'gantt'],
    email: [],
    canvassing: [],
    calls: [],
    firstmeasure: ['report_orders', 'report_cancellations'],
    lead_forms: []
  };
  const FRONTEND_APP_FLAG_DEFINITIONS = [
    {
      key: 'scheduling.routing',
      group: 'scheduling',
      flag: 'routing',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_ff57fef87c13d6","Routing View") ?? "Routing View"),
      description: (globalThis.PlatformLanguage?.text("settings","m_e2e9095deeaf64","Show the Routing view in Scheduling and project schedules.") ?? "Show the Routing view in Scheduling and project schedules.")
    },
    {
      key: 'scheduling.gantt',
      group: 'scheduling',
      flag: 'gantt',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_b70f51ceafd447","Gantt Project View") ?? "Gantt Project View"),
      description: (globalThis.PlatformLanguage?.text("settings","m_719b80039ebe36","Show the editable Gantt project timeline in Scheduling and project schedules.") ?? "Show the editable Gantt project timeline in Scheduling and project schedules.")
    },
    {
      key: 'platform.user_modals',
      group: 'platform',
      flag: 'user_modals',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_5465e0117dbfcb","User Modals") ?? "User Modals"),
      description: (globalThis.PlatformLanguage?.text("settings","m_d1a1f6b63f189d","Enable clickable user profile modals with uploaded-photo views.") ?? "Enable clickable user profile modals with uploaded-photo views.")
    },
    {
      key: 'platform.user_activity',
      group: 'platform',
      flag: 'user_activity',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_ba9a25f28d4328","User Activity") ?? "User Activity"),
      description: (globalThis.PlatformLanguage?.text("settings","m_c49e494406096b","Show activity streams in user profile modals.") ?? "Show activity streams in user profile modals.")
    },
    {
      key: 'platform.storage_limits',
      group: 'platform',
      flag: 'storage_limits',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_a1c374b2cedd5d","Storage Limits") ?? "Storage Limits"),
      description: (globalThis.PlatformLanguage?.text("settings","m_73ca635d16a8f8","Show storage usage and enforce media upload limits.") ?? "Show storage usage and enforce media upload limits.")
    },
    {
      key: 'platform.purchasable_storage',
      group: 'platform',
      flag: 'purchasable_storage',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_5d977eed9ee82d","Purchasable Storage") ?? "Purchasable Storage"),
      description: (globalThis.PlatformLanguage?.text("settings","m_48374f10ea4672","Show Get More Storage buttons and checkout entry points.") ?? "Show Get More Storage buttons and checkout entry points.")
    },
    {
      key: 'platform.free_storage_gb',
      group: 'platform',
      flag: 'free_storage_gb',
      type: 'number',
      min: 0,
      step: 0.25,
      defaultValue: 1,
      label: (globalThis.PlatformLanguage?.text("settings","m_6e82a072b5a16b","Free Storage GB") ?? "Free Storage GB"),
      description: (globalThis.PlatformLanguage?.text("settings","m_caf23e2d4f914d","Included media storage in gigabytes before upload limits apply.") ?? "Included media storage in gigabytes before upload limits apply.")
    },
    {
      // DEPRECATED (2026-08): legacy proposals app — superseded by Documents
      // on the unified Docs tab. Kept for historical records only.
      key: 'platform.proposals',
      group: 'platform',
      flag: 'proposals',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_42e1021f15da43","Proposals (Legacy)") ?? "Proposals (Legacy)"),
      description: (globalThis.PlatformLanguage?.text("settings","m_dada24269ebcf4","Deprecated legacy proposal builder. Superseded by Documents — kept only so historical signed proposals stay readable.") ?? "Deprecated legacy proposal builder. Superseded by Documents — kept only so historical signed proposals stay readable.")
    },
    {
      key: 'platform.sms_settings',
      group: 'platform',
      flag: 'sms_settings',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_0a057cd1556d6e","SMS Settings / 10DLC Registration") ?? "SMS Settings / 10DLC Registration"),
      description: (globalThis.PlatformLanguage?.text("settings","m_e932df1a9999da","Shows SMS settings and the 10DLC registration workflow.") ?? "Shows SMS settings and the 10DLC registration workflow.")
    },
    {
      key: 'platform.project_docs',
      group: 'platform',
      flag: 'project_docs',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_87d1844aa0e8e0","Project Docs") ?? "Project Docs"),
      description: (globalThis.PlatformLanguage?.text("settings","m_12c75f5e1fcb08","Enables project document storage, required documents, and document markup workflows.") ?? "Enables project document storage, required documents, and document markup workflows.")
    },

    {
      key: 'platform.sidebar_footer_layout',
      group: 'platform',
      flag: 'sidebar_footer_layout',
      type: 'select',
      defaultValue: 'stacked',
      label: (globalThis.PlatformLanguage?.text("settings","sidebar_footer_layout_label","Sidebar Footer Layout") ?? "Sidebar Footer Layout"),
      description: (globalThis.PlatformLanguage?.text("settings","sidebar_footer_layout_description","Stacked keeps the account on its own row at the bottom of the left column, with Settings, Apps and Help & support as icons above it. Inline shows all four as icons in one row.") ?? "Stacked keeps the account on its own row at the bottom of the left column, with Settings, Apps and Help & support as icons above it. Inline shows all four as icons in one row."),
      options: [
        ['stacked', (globalThis.PlatformLanguage?.text("settings","sidebar_footer_layout_stacked","Stacked (account on its own row)") ?? "Stacked (account on its own row)")],
        ['inline', (globalThis.PlatformLanguage?.text("settings","sidebar_footer_layout_inline","Inline (one row of icons)") ?? "Inline (one row of icons)")]
      ]
    },
    {

      key: 'platform.cobrand_sidebar_logo',
      group: 'platform',
      flag: 'cobrand_sidebar_logo',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_5ac10cc863487f","Co-Branded Sidebar Logo") ?? "Co-Branded Sidebar Logo"),
      description: (globalThis.PlatformLanguage?.text("settings","m_e7ff31104dfc77","Show the FirstMate logo in the org primary color before the company logo in the portal sidebar.") ?? "Show the FirstMate logo in the org primary color before the company logo in the portal sidebar.")
    },
    {
      key: 'platform.custom_fields',
      group: 'platform',
      flag: 'custom_fields',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_fa80e4709a93dc","Custom Fields Settings") ?? "Custom Fields Settings"),
      description: (globalThis.PlatformLanguage?.text("settings","m_c42392bf5a2696","Show the Custom Fields tab in Company Settings.") ?? "Show the Custom Fields tab in Company Settings.")
    },
    {
      key: 'platform.terminology_settings',
      group: 'platform',
      flag: 'terminology_settings',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_48a3b69f34e469","Terminology Settings") ?? "Terminology Settings"),
      description: (globalThis.PlatformLanguage?.text("settings","m_a742389142b697","Show the Terminology tab in Company Settings.") ?? "Show the Terminology tab in Company Settings.")
    },
    {
      key: 'platform.new_button_mode',
      group: 'platform',
      flag: 'new_button_mode',
      type: 'select',
      defaultValue: 'report',
      label: (globalThis.PlatformLanguage?.text("settings","m_ea4e85c86b21cb","New Button Mode") ?? "New Button Mode"),
      description: 'Choose whether the New button is hidden, opens the selector, or directly starts one workflow. doc:<type> actions start a new document of that type.',
      // Mirror of v1/platform/capability_defs.ts — doc:<type> options come from
      // the document type registry (v1/documents/types/registry.ts).
      options: [
        ['off', 'Off'],
        ['selector', 'Selector menu'],
        ['project', 'New Project'],
        ['contact', 'New Contact'],
        ['report', 'New Report'],
        ['document', 'New Document'],
        ['payment', 'New Payment'],
        ['appointment', 'New event'],
        ['doc:proposal', 'New Proposal'],
        ['doc:invoice', 'New Invoice'],
        ['doc:change_order', 'New Change Order'],
        ['doc:contract', 'New Contract'],
        ['doc:work_order', 'New Work Order'],
        ['doc:completion_certificate', 'New Completion Certificate'],
        ['doc:report', 'New Report Document']
      ]
    },
    {
      key: 'platform.new_button_items',
      group: 'platform',
      flag: 'new_button_items',
      type: 'multi_select',
      defaultValue: '',
      label: (globalThis.PlatformLanguage?.text("settings","m_161e1391aba43e","New Button Menu Items") ?? "New Button Menu Items"),
      description: (globalThis.PlatformLanguage?.text("settings","m_e26f254e86d268","Which actions the New button selector menu offers. Leave empty for the default menu.") ?? "Which actions the New button selector menu offers. Leave empty for the default menu."),
      options: [
        ['project', 'New Project'],
        ['contact', 'New Contact'],
        ['report', 'New Report'],
        ['document', 'New Document'],
        ['payment', 'New Payment'],
        ['appointment', 'New event'],
        ['doc:proposal', 'New Proposal'],
        ['doc:invoice', 'New Invoice'],
        ['doc:change_order', 'New Change Order'],
        ['doc:contract', 'New Contract'],
        ['doc:work_order', 'New Work Order'],
        ['doc:completion_certificate', 'New Completion Certificate'],
        ['doc:report', 'New Report Document']
      ]
    },
    {
      // DEPRECATED with platform.proposals (legacy builder only).
      key: 'platform.proposal_agent',
      group: 'platform',
      flag: 'proposal_agent',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_55e3d0f5cab715","Proposal Agent (Legacy)") ?? "Proposal Agent (Legacy)"),
      description: (globalThis.PlatformLanguage?.text("settings","m_2bacce01982e03","Show the AI prompt panel inside the legacy proposal builder.") ?? "Show the AI prompt panel inside the legacy proposal builder.")
    },
    {
      key: 'platform.terminology_agent',
      group: 'platform',
      flag: 'terminology_agent',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_5399115329023c","Terminology Assistant") ?? "Terminology Assistant"),
      description: (globalThis.PlatformLanguage?.text("settings","m_04e68e6ef126a2","Show the AI navigation and draft-editing assistant in Company Settings terminology.") ?? "Show the AI navigation and draft-editing assistant in Company Settings terminology.")
    },
    {
      key: 'calls.app',
      group: 'calls',
      flag: 'app',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_e830f5588df87c","Calls") ?? "Calls"),
      description: (globalThis.PlatformLanguage?.text("settings","m_a354ba150ced9a","Enables the Calls tab and call workflow settings.") ?? "Enables the Calls tab and call workflow settings.")
    },
    {
      key: 'firstmeasure.report_orders',
      group: 'firstmeasure',
      flag: 'report_orders',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_17630b94ac99af","Report Orders") ?? "Report Orders"),
      description: (globalThis.PlatformLanguage?.text("settings","m_750f7e4bfa007e","Enables ordering FirstMeasure roof measurement reports.") ?? "Enables ordering FirstMeasure roof measurement reports.")
    },
    {
      key: 'firstmeasure.gutter_reports',
      group: 'firstmeasure',
      flag: 'gutter_reports',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_40da2a15c4c538","Gutter Reports") ?? "Gutter Reports"),
      description: (globalThis.PlatformLanguage?.text("settings","m_0af49bf2406125","Enables roof and gutter measurement report options.") ?? "Enables roof and gutter measurement report options."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.weather_reports',
      group: 'firstmeasure',
      flag: 'weather_reports',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_4135c88a37b206","Historical Weather Reports") ?? "Historical Weather Reports"),
      description: (globalThis.PlatformLanguage?.text("settings","m_cfc1cb19ed3610","Enables historical severe-weather report ordering and project report tabs.") ?? "Enables historical severe-weather report ordering and project report tabs."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.measurement_report_summary',
      group: 'firstmeasure',
      flag: 'measurement_report_summary',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_61475c94fc5ef8","Measurement Report Summary") ?? "Measurement Report Summary"),
      description: (globalThis.PlatformLanguage?.text("settings","m_dd51b76aa7ff71","Enables the gated roof report summary sub-tab in project reports.") ?? "Enables the gated roof report summary sub-tab in project reports."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.report_expedite_options',
      group: 'firstmeasure',
      flag: 'report_expedite_options',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_a0fefc54f024ee","Report Expedite Options") ?? "Report Expedite Options"),
      description: (globalThis.PlatformLanguage?.text("settings","m_8beeaad0758589","Enables customer-facing turnaround choices and after-the-fact expediting for report orders.") ?? "Enables customer-facing turnaround choices and after-the-fact expediting for report orders."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.report_cancellations',
      group: 'firstmeasure',
      flag: 'report_cancellations',
      defaultValue: true,
      label: (globalThis.PlatformLanguage?.text("settings","m_db2dd4d57cb448","Report Cancellations") ?? "Report Cancellations"),
      description: (globalThis.PlatformLanguage?.text("settings","m_b6d77b0e49bad9","Enables customer cancellation of report orders during the grace period.") ?? "Enables customer cancellation of report orders during the grace period."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.report_followup',
      group: 'firstmeasure',
      flag: 'report_followup',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_dd8a6e48a5a4ec","Report Follow-up") ?? "Report Follow-up"),
      description: (globalThis.PlatformLanguage?.text("settings","m_15acdb8073035c","Enables customer issue reports, correction requests, additional structure requests, and the Changes Pending tab.") ?? "Enables customer issue reports, correction requests, additional structure requests, and the Changes Pending tab."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.instant_reports',
      group: 'firstmeasure',
      flag: 'instant_reports',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_ab5b0b030f54e9","Instant Reports") ?? "Instant Reports"),
      description: (globalThis.PlatformLanguage?.text("settings","m_0cb88e90296189","Enables FirstMeasure instant report options.") ?? "Enables FirstMeasure instant report options."),
      requires: ['firstmeasure.report_orders']
    },
    {
      key: 'firstmeasure.referral_program_banner',
      group: 'firstmeasure',
      flag: 'referral_program_banner',
      defaultValue: false,
      label: (globalThis.PlatformLanguage?.text("settings","m_3e8e5a2bbcf853","Referral Program Banner") ?? "Referral Program Banner"),
      description: (globalThis.PlatformLanguage?.text("settings","m_b88e5c5e0317bb","Enables the customer referral banner.") ?? "Enables the customer referral banner.")
    }
  ];
  let appFlagsLoadAttempted = false;
  let permissionsLoadAttempted = false;
  // Developer Settings tab state. Module-scoped so drafts survive sub-tab
  // switches and re-renders within a session.
  const capabilityUi = {
    view: 'features',
    search: '',
    draft: {},            // key -> value overrides not yet saved (diff vs raw)
    collapsed: {},        // top-level key -> true when collapsed
    presetForm: null,     // { name, description } while the save-preset form is open
    presetDiff: '',       // preset id with an open apply-confirmation panel
    access: null,         // { roles, me } cache for the permission sets view
    accessLoading: false,
    roleForm: null,       // { name, permissions } while creating a set
    roleEdit: null        // { roleId, permissions } while editing a custom set
  };
  function appFlag(group, flag){
    if (appFlagsLoaded()) {
      if (window.PlatformAPI?.appFlags?.has?.(group, flag)) return true;
      const value = window.PlatformAPI?.appFlags?.value?.(group, flag, undefined);
      return typeof value === 'boolean' ? value : (DEFAULT_VISIBLE_APP_FLAGS[group] || []).includes(flag);
    }
    return (DEFAULT_VISIBLE_APP_FLAGS[group] || []).includes(flag);
  }
  function appFlagValue(group, flag, fallback = null){
    if (appFlagsLoaded()) return window.PlatformAPI?.appFlags?.value?.(group, flag, fallback) ?? fallback;
    return fallback;
  }
  function appFlagDefinitions(){
    const backendDefinitions = window.Portal?.appFlags?.current?.()?.definitions || window.PlatformAPI?.appFlags?.current?.()?.definitions;
    const normalize = (definition) => ({
      key: String(definition.key || `${definition.group || ''}.${definition.flag || ''}`).trim(),
      group: String(definition.group || '').trim(),
      flag: String(definition.flag || '').trim(),
      type: String(definition.type || 'boolean').trim() || 'boolean',
      defaultValue: definition.default ?? definition.defaultValue ?? false,
      label: String(definition.label || definition.flag || definition.key || '').trim(),
      description: String(definition.description || '').trim(),
      requires: Array.isArray(definition.requires) ? definition.requires : [],
      options: Array.isArray(definition.options) ? definition.options : [],
      min: definition.min,
      step: definition.step
    });
    if (Array.isArray(backendDefinitions) && backendDefinitions.length) {
      const merged = backendDefinitions.map(normalize).filter((definition) => definition.key && definition.group && definition.flag);
      const knownKeys = new Set(merged.map((definition) => definition.key));
      FRONTEND_APP_FLAG_DEFINITIONS.forEach((definition) => {
        if (!knownKeys.has(definition.key)) merged.push(normalize(definition));
      });
      return merged;
    }
    return FRONTEND_APP_FLAG_DEFINITIONS;
  }
  function storageLimitsEnabled(){ return appFlag('platform', 'storage_limits'); }
  function purchasableStorageEnabled(){ return appFlag('platform', 'purchasable_storage'); }
  function freeStorageGB(){ return Math.max(0, Number(appFlagValue('platform', 'free_storage_gb', 2) ?? 2)); }
  function storageLimitBytes(){ return window.PlatformAPI?.mediaStorage?.bytesFromGB?.(freeStorageGB()) || freeStorageGB() * 1024 * 1024 * 1024; }
  function formatStorageBytes(bytes){ return window.PlatformAPI?.mediaStorage?.formatBytes?.(bytes) || `${Math.round(Number(bytes || 0) / (1024 * 1024))} MB`; }
  function leadImportFlagState(){
    const leadImport = appFlag('platform', 'lead_import');
    const inboundEmail = appFlag('email', 'inbound_lead_import');
    const email = inboundEmail || (leadImport && inboundEmail);
    const website = appFlag('platform', 'website_embed_import');
    const canvassing = appFlag('canvassing', 'app');
    const contactForm = website && appFlag('lead_forms', 'contact_form');
    const appointmentForm = website && appFlag('lead_forms', 'appointment_form');
    const instantEstimate = website && appFlag('lead_forms', 'instant_estimate');
    const forms = contactForm || appointmentForm || instantEstimate;
    return {
      email,
      website: website || forms,
      canvassing,
      contactForm,
      appointmentForm,
      instantEstimate,
      forms,
      any: leadImport || email || website || forms || canvassing
    };
  }
  function appFlagsLoaded(){
    return !!window.PlatformAPI?.appFlags?.current?.();
  }

  function appBelongsInSettings(appId, fallback = true){
    const placements = window.PlatformAPI?.appFlags?.current?.()?.app_placements || {};
    const key = String(appId || '').trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(placements, key)) return fallback;
    return placements[key] === 'settings';
  }
  function permissionsLoaded(){
    const perms = window.Portal?.currentUser?.permissions;
    return !!(perms && typeof perms === 'object' && Object.keys(perms).length);
  }
  function waitForPermissions(panel){
    if (permissionsLoaded() || permissionsLoadAttempted) return false;
    permissionsLoadAttempted = true;
    window.Portal?.ui?.tabLoading?.show?.(panel, { title:(globalThis.PlatformLanguage?.text("settings","m_181ce1312cbb5f","Loading Settings…") ?? "Loading Settings…"), detail:'Opening your settings.' });
    window.Portal?.credits?.refreshCredits?.().then(() => mount(panel)).catch(() => mount(panel));
    return true;
  }
  function waitForAppFlags(panel){
    if (!window.PlatformAPI?.appFlags?.load || appFlagsLoaded() || appFlagsLoadAttempted) return false;
    appFlagsLoadAttempted = true;
    window.Portal?.ui?.tabLoading?.show?.(panel, { title:(globalThis.PlatformLanguage?.text("settings","m_181ce1312cbb5f","Loading Settings…") ?? "Loading Settings…"), detail:'Opening your settings.' });
    window.Portal?.appFlags?.load?.().then(() => mount(panel)).catch(() => mount(panel));
    return true;
  }
  // The page is drawn with the settings kit (libraries/settings-kit), so the kit and its styles come first.
  let kitStyled = false;
  function waitForStyles(panel){
    if (kitStyled) return false;
    window.Portal?.ui?.tabLoading?.show?.(panel, { title:(globalThis.PlatformLanguage?.text("settings","m_181ce1312cbb5f","Loading Settings…") ?? "Loading Settings…") });
    window.FirstMateEmbeddableApps.ensureFiles(['/libraries/settings-kit/kit.js']).then(() => window.FirstMateSettingsKit.styled()).then(() => { kitStyled = true; mount(panel); }).catch((error) => console.error(error));
    return true;
  }
  function settingsCookieValue(name){
    const target = `${encodeURIComponent(name)}=`;
    return document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(target))?.slice(target.length) || '';
  }
  // --- MOUNT ---
  function mount(panel, mountContext = {}){
    const suppliedContext = mountContext && Object.keys(mountContext).length ? mountContext : null;
    const context = suppliedContext || panel.__companySettingsMountContext || {};
    if (suppliedContext) panel.__companySettingsMountContext = suppliedContext;
    const embeddedSettingsTab = String(context?.params?.settingsTab || '').trim();
    const embeddedSettings = context?.params?.embedded === true && !!embeddedSettingsTab;
    const embeddedRoute = {
      sub:embeddedSettingsTab,
      workflow:'',
      workflowStep:'',
      settingsView:String(context?.params?.settingsView || '').trim(),
      settingsEntity:String(context?.params?.settingsEntity || '').trim(),
      scopeTemplateView:'',
      terminologyQuery:'',
      terminologySection:'',
      terminologyStatus:''
    };
    if (waitForPermissions(panel)) return;
    if (waitForAppFlags(panel)) return;
    if (waitForStyles(panel)) return;
    panel.dataset.companySettingsMounted = '1';
    const terminologyLabel = (key, fallback) => window.Portal?.terminology?.get?.(key, fallback) || fallback;
    const refreshSettingsTabLabels = () => {
      panel.querySelectorAll('[data-settings-terminology-key]').forEach((node) => {
        const key = String(node.dataset.settingsTerminologyKey || '').trim();
        if (key) node.textContent = terminologyLabel(key, node.textContent || key);
      });
      try { drawRail(); } catch (_) { /* not drawn yet */ }
    };
    // PERMISSIONS: check what sub-tabs to show
    const canLeftColumnSettings = appFlag('platform', 'left_column_settings');
    const canMessageTranslation = appFlag('apps', 'channels');
    const canCompany = hasPerm('manage_company_settings');
    const canFeed = hasPerm('manage_feed') && appFlag('platform', 'photos_feed');
    const extendedPalette = appFlag('platform', 'company_extended_palette');
    const companyBusinessAddress = appFlag('platform', 'company_business_address');
    const advancedLogos = appFlag('platform', 'company_advanced_logos');
    const canPayments = canCompany && appFlag('platform', 'money');
    const canCrm = canCompany && appFlag('apps', 'crm');
    const canContacts = canCompany && appFlag('platform', 'contacts') && appBelongsInSettings('portal.contacts');
    const canAutomations = canCompany && appFlag('apps', 'crm') && appFlag('crm', 'automations');
    // Equipment keeps its settings in both discovery paths: the Equipment
    // app's Settings view and Company Settings. App placement only controls
    // the full app launcher, not this shared settings surface.
    // Equipment uses a fixed Simple feature set for now; no org controls are exposed.
    const canEquipment = false;
    const canLiveChat = canCompany && appFlag('apps', 'live_chat');
    // Communications is one set of pages (comms/settings.js), each shown to who may change it: everyone has their own
    // phone there. Without the Communications app it is the website chat, and call lists and texting keep their own pages.
    const hasCommsApp = appFlag('apps', 'comms');
    const canComms = hasCommsApp || canLiveChat;
    const canChannels = (canCompany || hasPerm('manage_channels')) && appFlag('apps', 'channels') && appBelongsInSettings('portal.channels');
    const canCustomFields = canCompany && appFlag('platform', 'custom_fields');
    const canUsers   = canCompany || hasPerm('manage_company_users') || hasPerm('manage_company_user_permissions');
    const canPayroll = (canCompany || hasPerm('manage_payroll')) && appFlag('apps', 'payroll') && appBelongsInSettings('portal.payroll');
    const reportsEnabled = appFlag('apps', 'firstmeasure');
    const canReports = hasPerm('manage_report_settings') && reportsEnabled;
    // Reports › Default materials and labor is the Materials app's Calculations editor: only with platform.materials (FM-394).
    const canReportDefaults = canReports && appFlag('platform', 'materials');
    const canBilling = hasPerm('manage_billing') && appFlag('apps', 'billing');
    const leadFlags = leadImportFlagState();
    const canLeadImport = canCompany && appFlag('platform', 'lead_import') && !!window.EmailAPI?.leadImport;
    const canPricebook = canCompany && appFlag('platform', 'pricebook');
    // Settings › Material calculations: the Operations settings that have no Settings page of their own (GP-73:
    // materials/settings.js, mountInline: Calculations and Resource categories), each by its own capability and
    // permission; the section shows when at least one is allowed. The price book and its suppliers are Pricebook, crews
    // are People › Groups, and equipment is the Equipment app; a project's Operations settings show them all together.
    const canMaterials = (window.FirstMateMaterialsSettings?.sections?.({ surface:'settings' }) || []).length > 0;
    const companyFontsEnabled = appFlag('platform', 'documents');
    const canDocuments = canCompany && appFlag('platform', 'project_docs') && appBelongsInSettings('documents.studio');
    const canConfiguration = canCompany && appFlag('platform', 'configuration');
    const canScheduling = canCompany && appFlag('platform', 'scheduling') && appBelongsInSettings('portal.scheduling');
    const canTerminology = canCompany && appFlag('platform', 'terminology_settings');
    const canScopeFlags = canCompany && appFlag('platform', 'expanded_access') && appFlag('apps', 'projects');
    const canScopeTemplates = canCompany && appFlag('platform', 'expanded_access') && appFlag('apps', 'projects');
    const canCallWorkflows = !hasCommsApp && canCompany && appFlag('calls', 'app');
    const canStorage = canCompany && storageLimitsEnabled();
    const canSmsSettings = !hasCommsApp && canCompany && (appFlag('platform', 'sms_settings') || window.FirstMatePlatformBilling?.configured('platform', 'sms_settings'));
    const canDomains = canCompany && appFlag('apps', 'web_editor') && appFlag('web_editor', 'custom_domains');
    const canAssistant = appFlag('apps', 'assistant') && (canCompany || hasPerm('use_assistant') || hasPerm('view_projects') || hasPerm('manage_projects'));
    // GP-121: My Settings is offered only when it has a personal preference to show. The assistant's personal
    // instructions and memories live in AI Agents, not here. Interface language needs localization on as well.
    const canInterfaceLanguage = appFlag('platform', 'my_settings') && appFlag('firstmeasure', 'report_localization');
    const canMySettings = canInterfaceLanguage || canLeftColumnSettings || canMessageTranslation;
    const canAppFlags = canCompany && window.Portal?.appFlags?.current?.()?.test_admin === true;
    const canPlatformBilling = window.FirstMatePlatformBilling?.isEnabled({definitions:appFlagDefinitions(),has:appFlag}) === true && (hasPerm('view_platform_billing') || hasPerm('manage_platform_billing') || canAppFlags);
    // Every signed-in member can manage their own notification preferences.
    // Canonical Settings information architecture. A new broad Settings page
    // is declared exactly once here: stable route id, permission/flag gate,
    // icon, title, subtitle, and its existing pane ids. The shared shell below
    // derives navigation, headings, accessibility, and active state from it.
    const settingsSections = [
      { id:'my_settings', group:'you', allowed:canMySettings, icon:'fas fa-user-gear', title:(globalThis.PlatformLanguage?.text("settings","m_6e5a74a20b5ea1","My Settings") ?? "My Settings"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_005931f3534c4a","Personal preferences for your account.") ?? "Personal preferences for your account."), tabId:'csTabMySettings', paneId:'csPaneMySettings' },
      { id:'notifications', group:'you', allowed:appFlag('apps', 'notifications'), icon:'fas fa-bell', title:(globalThis.PlatformLanguage?.text("settings","m_5a9115e4033cb3","Notifications") ?? "Notifications"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_c5f15c570faa05","Choose which updates appear here and on your phone.") ?? "Choose which updates appear here and on your phone."), tabId:'csTabNotifications', paneId:'csPaneNotifications' },
      { id:'company', group:'company', allowed:canCompany, icon:'fas fa-building', term:'settings.company_tab', title:(globalThis.PlatformLanguage?.text("settings","m_500872d3c049f6","Company") ?? "Company"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_b21fe34fffb4ad","Company identity, contact details, branding, and defaults.") ?? "Company identity, contact details, branding, and defaults."), tabId:'csTabCompany', paneId:'csPaneCompany' },
      { id:'money', group:'apps', many:true, allowed:canPayments, icon:'fas fa-chart-line', title:settingsText('financials', 'Financials'), subtitle:settingsText('financials_note', 'Online payments, invoices, reminders, costs and accounting.'), tabId:'csTabMoney', paneId:'csPaneMoney' },
      { id:'calls', group:'work', many:true, allowed:canCallWorkflows, icon:'fas fa-phone', title:(globalThis.PlatformLanguage?.text("settings","phone_call_lists","Call Lists") ?? "Call Lists"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_cb8b711a9efc4a","Configure call lists, assignments, follow-ups, and outcomes.") ?? "Configure call lists, assignments, follow-ups, and outcomes."), tabId:'csTabCalls', paneId:'csPaneCalls' },
      { id:'contacts', group:'apps', many:true, allowed:canContacts, icon:'fas fa-address-book', term:'contacts.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_6fe082da60f3b0","Contacts") ?? "Contacts"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_3b1e71af416b42","Import contacts and review prior imports.") ?? "Import contacts and review prior imports."), tabId:'csTabContacts', paneId:'csPaneContacts' },
      { id:'connections', group:'company', allowed:canCompany && appFlag('platform', 'connections'), icon:'fas fa-plug', title:'Connections', subtitle:'Manage API & agents, MCP, social posts, lead imports and calendar sync.', tabId:'csTabConnections', paneId:'csPaneConnections' },
      { id:'equipment', group:'apps', allowed:canEquipment, icon:'fas fa-truck-pickup', term:'equipment.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_2813f320a63b94","Equipment") ?? "Equipment"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_d081ea6e554702","Configure equipment types and operating defaults.") ?? "Configure equipment types and operating defaults."), tabId:'csTabEquipment', paneId:'csPaneEquipment' },
      { id:'comms', group:'apps', many:true, allowed:canComms, icon:'fas fa-tower-broadcast', term:'settings.comms_tab', title:(globalThis.PlatformLanguage?.text("settings","m_643fa01aa77d59","Communications") ?? "Communications"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_a57e07cfe360a2","Communication preferences and reusable message templates.") ?? "Communication preferences and reusable message templates."), tabId:'csTabComms', paneId:'csPaneComms' },
      { id:'assistant', group:'company', allowed:canAssistant, icon:'fas fa-wand-magic-sparkles', term:'settings.assistant_tab', title:(globalThis.PlatformLanguage?.text("settings","m_b9c1b384e304f3","AI Agents") ?? "AI Agents"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_f6b2be6bd071ce","Manage AI assistant capabilities and access.") ?? "Manage AI assistant capabilities and access."), tabId:'csTabAssistant', paneId:'csPaneAssistant' },
      // Settings › API & agents (docs/architecture/api-access.md): connect your own agents with a key. Shown while the organization has the API on; the page itself says who to ask when the person may not connect.
      { id:'api_access', group:'company', allowed:appFlag('platform', 'api_access') && !(canCompany && appFlag('platform', 'connections')), icon:'fas fa-key', title:(globalThis.PlatformLanguage?.text("api-access","section_title","API & agents") ?? "API & agents"), subtitle:(globalThis.PlatformLanguage?.text("api-access","section_subtitle","Connect your own AI agents and programs to FirstMate.") ?? "Connect your own AI agents and programs to FirstMate."), tabId:'csTabApiAccess', paneId:'csPaneApiAccess' },
      { id:'channels', group:'apps', allowed:canChannels, icon:'fas fa-hashtag', term:'settings.channels_tab', title:(globalThis.PlatformLanguage?.text("settings","m_dc8b4f6c066b30","Channels") ?? "Channels"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_a06b0178fbed3b","Manage team channels and channel defaults.") ?? "Manage team channels and channel defaults."), tabId:'csTabChannels', paneId:'csPaneChannels' },
      { id:'feed', group:'apps', allowed:canFeed, icon:'fas fa-newspaper', title:'Feed', subtitle:'Choose which activities appear as posts on each board.', tabId:'csTabFeed', paneId:'csPaneFeed' },
      { id:'people', group:'company', many:true, allowed:canUsers, icon:'fas fa-user-group', title:(globalThis.PlatformLanguage?.text("settings","people_title","People") ?? "People"), subtitle:(globalThis.PlatformLanguage?.text("settings","people_subtitle","Users, groups, departments and outside companies.") ?? "Users, groups, departments and outside companies."), tabId:'csTabPeople', paneId:'csPanePeople' },
      { id:'payroll', group:'apps', many:true, allowed:canPayroll, icon:'fas fa-money-check-dollar', term:'payroll.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_45e0abb75231e4","Payroll") ?? "Payroll"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_208856d6358307","Configure pay schedules, assignments, and earnings.") ?? "Configure pay schedules, assignments, and earnings."), tabId:'csTabPayroll', paneId:'csPanePayroll' },
      { id:'reports', group:'apps', allowed:canReports, icon:'fas fa-file-lines', term:'reports.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_fc81637c875032","Reports") ?? "Reports"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_2024eaccc14e3f","Set defaults for measurement and customer reports.") ?? "Set defaults for measurement and customer reports."), tabId:'csTabReports', paneId:'csPaneReports' },
      { id:'documents', group:'apps', allowed:canDocuments, icon:'fas fa-folder-open', term:'documents.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_5d7c7ad6033624","Documents") ?? "Documents"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_d5a227b68d5c47","Choose required project documents and defaults.") ?? "Choose required project documents and defaults."), tabId:'csTabDocuments', paneId:'csPaneDocuments' },
      // Settings › Automations (docs/architecture/automations-app.md): every automation the organization has, with the assistant beside it.
      { id:'automations', group:'work', allowed:canCompany, icon:'fas fa-bolt', title:(globalThis.PlatformLanguage?.text("settings","automations_app_section","Automations") ?? "Automations"), subtitle:(globalThis.PlatformLanguage?.text("settings","automations_app_section_subtitle","Everything that happens automatically, in plain English, and the assistant to explain and change it.") ?? "Everything that happens automatically, in plain English, and the assistant to explain and change it."), tabId:'csTabAutomationsApp', paneId:'csPaneAutomationsApp' },
      { id:'configuration', group:'work', many:true, allowed:canConfiguration, icon:'fas fa-sliders', term:'settings.configuration_tab', title:(globalThis.PlatformLanguage?.text("settings","m_ef47bee58d2566","Configuration") ?? "Configuration"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_7087081b1308e1","Manage shared settings, insights, and app access.") ?? "Manage shared settings, insights, and app access."), tabId:'csTabConfiguration', paneId:'csPaneConfiguration' },
      { id:'scheduling', group:'apps', many:true, allowed:canScheduling, icon:'fas fa-calendar-days', term:'scheduling.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_4249990706c50e","Scheduling") ?? "Scheduling"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_25f4aecc27c9a1","Appointment confirmations, availability, and assignment rules.") ?? "Appointment confirmations, availability, and assignment rules."), tabId:'csTabScheduling', paneId:'csPaneScheduling' },
      { id:'project_scopes', group:'work', many:true, allowed:canScopeTemplates, parent:canConfiguration ? 'configuration' : '', icon:'fas fa-layer-group', title:(globalThis.PlatformLanguage?.text("settings","m_7932b921135406","Project Scopes") ?? "Project Scopes"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_eeffd1a4887236","Choose project scopes and configure each scope’s workflow, fields, resources, and automations.") ?? "Choose project scopes and configure each scope’s workflow, fields, resources, and automations."), tabId:'csTabScopeTemplates', paneId:'csPaneScopeTemplates' },
      { id:'storage', group:'company', allowed:false, icon:'fas fa-hard-drive', term:'settings.storage_tab', title:(globalThis.PlatformLanguage?.text("settings","m_6a8d5a5b6c23db","Storage") ?? "Storage"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_4926f46a0a9736","Review media usage and storage limits.") ?? "Review media usage and storage limits."), tabId:'csTabStorage', paneId:'csPaneStorage' },
      { id:'sms', group:'work', allowed:canSmsSettings, icon:'fas fa-message', title:(globalThis.PlatformLanguage?.text("settings","phone_settings_title","Phone Settings") ?? "Phone Settings"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_db381c7db3160e","Manage phone lines, voicemail, routing, messaging, and tracking numbers.") ?? "Manage phone lines, voicemail, routing, messaging, and tracking numbers."), tabId:'csTabSms', paneId:'csPaneSms' },
      { id:'domains', group:'company', allowed:canDomains, icon:'fas fa-globe', term:'settings.domains_tab', title:(globalThis.PlatformLanguage?.text("settings","m_7e6427ce4061f4","Domains & Hosting") ?? "Domains & Hosting"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_c02d45f8191c42","Register, connect, and manage website domains.") ?? "Register, connect, and manage website domains."), tabId:'csTabDomains', paneId:'csPaneDomains' },
      { id:'app_flags', group:'dev', many:true, allowed:canAppFlags, icon:'fas fa-code', term:'settings.developer_settings_tab', title:(globalThis.PlatformLanguage?.text("settings","developer_settings_title","Developer Settings") ?? "Developer Settings"), subtitle:(globalThis.PlatformLanguage?.text("settings","developer_settings_subtitle","Developer tools, feature flags, and app configuration.") ?? "Developer tools, feature flags, and app configuration."), tabId:'csTabAppFlags', paneId:'csPaneAppFlags' },
      { id:'pricebook', group:'work', many:true, allowed:canPricebook, icon:'fas fa-book', term:'pricebook.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_f574625863d5b7","Pricebook") ?? "Pricebook"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_c23b3b22698ba1","Manage the organization price book, global references, variants, and artifact pricing rules.") ?? "Manage the organization price book, global references, variants, and artifact pricing rules."), tabId:'csTabPricebook', paneId:'csPanePricebook' },
      { id:'materials', group:'work', many:true, allowed:canMaterials, icon:'fas fa-boxes-stacked', title:(globalThis.PlatformLanguage?.text("settings","material_calculations_section","Material calculations") ?? "Material calculations"), subtitle:(globalThis.PlatformLanguage?.text("settings","material_calculations_section_subtitle","How materials and labor are worked out from a measurement report, and the columns on the Materials tab.") ?? "How materials and labor are worked out from a measurement report, and the columns on the Materials tab."), tabId:'csTabMaterials', paneId:'csPaneMaterials' },
      // Forms and Workflows moved to Templates › Forms (GP-728; openFormsTemplatesFor sends its old links there).
      // Lead Import (GP-588): the branch lead inbox and lead services, a category of its own.
      { id:'lead_import', group:'work', allowed:canLeadImport, icon:'fas fa-envelope', term:'leads.lead_import_view', title:(globalThis.PlatformLanguage?.text("settings","m_6e6f9d1c57bf50","Lead Import") ?? "Lead Import"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_ea949dd8138fa3","The lead inbox and lead services that bring in new leads.") ?? "The lead inbox and lead services that bring in new leads."), tabId:'csTabLeadImport', paneId:'csPaneLeadImport' },
      { id:'billing', group:'company', many:true, allowed:canBilling || canPlatformBilling, icon:'fas fa-credit-card', term:'billing.settings_tab', title:(globalThis.PlatformLanguage?.text("settings","m_831d8d28763333","Billing") ?? "Billing"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_15b15ae2348691","Manage plan billing, balance, and automatic top-ups.") ?? "Manage plan billing, balance, and automatic top-ups."), tabId:'csTabBilling', paneId:'csPaneBilling' },
      { id:'app_download', group:'you', allowed:appFlag('mobile','app_download'), icon:'fas fa-mobile-alt', title:(globalThis.PlatformLanguage?.text("settings","m_547bfda0c7f70d","App download") ?? "App download"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_18f3026e47ac02","FirstMeasure on your phone.") ?? "FirstMeasure on your phone."), tabId:'csTabAppDownload', paneId:'csPaneAppDownload' },
      // Offline (docs/architecture/offline.md): this device's saved data. Shown where the offline worker is in use; the page is drawn by platform-offline/offline-ui.js.
      { id:'offline', group:'you', allowed:!!window.PlatformOfflineUI?.mountSettings, icon:'fas fa-cloud-arrow-down', title:(globalThis.PlatformLanguage?.text("platform-offline","set_section_title","Offline") ?? "Offline"), subtitle:(globalThis.PlatformLanguage?.text("platform-offline","set_section_subtitle","Saved data and waiting changes on this device.") ?? "Saved data and waiting changes on this device."), tabId:'csTabOffline', paneId:'csPaneOffline' }
    ];
    const availableSettingsSections = settingsSections.filter((section) => section.allowed);
    // The list on the left, sorted: the person, the company, its apps by name, how its work is set up, and FirstMate's own tools.
    const SETTINGS_GROUPS = [['you', 'You'], ['company', 'Company'], ['apps', 'Apps'], ['work', 'Work'], ['dev', '']];
    const GROUP_ORDER = ['my_settings', 'notifications', 'app_download', 'offline', 'company', 'people', 'billing', 'assistant', 'connections', 'api_access', 'domains', 'project_scopes', 'automations', 'pricebook', 'materials', 'configuration', 'lead_import', 'calls', 'sms', 'app_flags'];
    const railGroups = () => SETTINGS_GROUPS.map(([id, title]) => ({ id, title:title ? window.FirstMateSettingsKit.t(`group_${id}`, title) : '',
      items:availableSettingsSections.filter((section) => !section.parent && section.group === id)
        .sort((left, right) => (id === 'apps' ? sectionTitle(left).localeCompare(sectionTitle(right)) : GROUP_ORDER.indexOf(left.id) - GROUP_ORDER.indexOf(right.id)))
        .map((section) => ({ id:section.id, title:sectionTitle(section), icon:section.icon, attrs:`id="${section.tabId}" class="cs-tab" data-settings-section="${section.id}"`, labelAttrs:section.term ? `data-settings-terminology-key="${escapeHtml(section.term)}"` : '' })) }));
    const sectionFor = (id) => availableSettingsSections.find((section) => section.id === id) || null;
    const sectionTitle = (section) => section ? (section.term ? terminologyLabel(section.term, section.title) : section.title) : '';
    const navSection = (section) => (section?.parent && sectionFor(section.parent)) || section;
    const navSelected = (id, which) => id === which || sectionFor(which)?.parent === id;
    const defaultActiveTab = sectionFor('my_settings')?.id || availableSettingsSections[0]?.id || 'my_settings';
    if (viewState.activeTab === 'platform_billing') viewState.activeTab = 'billing';
    if (viewState.activeTab === 'storage') { viewState.activeTab = 'billing'; viewState.billingView = 'storage'; }
    if (viewState.activeTab === 'crm' || viewState.activeTab === 'custom_fields' || viewState.activeTab === 'terminology') viewState.activeTab = 'configuration';
    if (['scope_templates', 'scope_flags'].includes(viewState.activeTab)) viewState.activeTab = 'project_scopes';
    if (viewState.activeTab === 'call_workflows') viewState.activeTab = 'calls';
    if (viewState.activeTab === 'live_chat' || hasCommsApp && ['calls', 'sms'].includes(viewState.activeTab)) viewState.activeTab = 'comms';
    if (viewState.activeTab === 'users' || viewState.activeTab === 'crews') viewState.activeTab = 'people';
    const tabAllowed = (tab) => !!sectionFor(tab);
    const normalizeSettingsLocation = (location = {}) => {
      const normalized = { ...location };
      if (normalized.sub === 'platform_billing') normalized.sub = 'billing';
      if (normalized.sub === 'storage') { normalized.sub = 'billing'; normalized.settingsView = 'storage'; }
      if (normalized.sub === 'call_workflows') { normalized.sub = 'calls'; normalized.settingsView = ''; }
      // Lead Import was a sub-page of Forms and Leads until GP-588; its old links open its own category.
      if (normalized.sub === 'forms' && normalized.settingsView === 'email') { normalized.sub = 'lead_import'; normalized.settingsView = ''; normalized.settingsEntity = ''; }
      if (normalized.sub === 'crm') {
        if (normalized.settingsView === 'calls') { normalized.sub = 'calls'; normalized.settingsView = ''; }
        else { normalized.sub = 'configuration'; normalized.settingsView = normalized.settingsView === 'misc' ? 'celebrations' : 'projects'; }
      }
      if (normalized.sub === 'custom_fields' || normalized.sub === 'terminology') {
        normalized.settingsView = normalized.sub;
        normalized.sub = 'configuration';
      }
      // Communications has its pages in one place (comms/settings.js): the chat, call lists and phone categories were these.
      if (normalized.sub === 'live_chat') { normalized.sub = 'comms'; normalized.settingsView = 'chat'; normalized.settingsEntity = ''; }
      if (hasCommsApp && normalized.sub === 'calls') { normalized.sub = 'comms'; normalized.settingsView = 'lists'; }
      if (hasCommsApp && normalized.sub === 'sms') { normalized.sub = 'comms'; normalized.settingsView = normalized.workflow === '10dlc' ? 'texts' : 'me'; normalized.settingsEntity = ''; }
      // Settings › Automations is its own section; an older link to one scope's automations opens that scope's own section.
      if (normalized.sub === 'automations' && String(normalized.settingsEntity || '').startsWith('scope:')) {
        normalized.sub = 'project_scopes';
        normalized.settingsView = 'editor';
        normalized.scopeTemplateView = 'automations';
      }
      if (normalized.sub === 'scope_templates' || normalized.sub === 'scope_flags') normalized.sub = 'project_scopes';
      // Users, Departments and Crews and Subcontractors became People; their links land on the matching People page.
      if (normalized.sub === 'users') { normalized.sub = 'people'; normalized.settingsView = normalized.settingsView === 'departments' ? 'departments' : 'users'; }
      if (normalized.sub === 'crews') { normalized.sub = 'people'; normalized.settingsView = normalized.settingsView === 'connections' ? 'subcontractors' : 'groups'; }
      return normalized;
    };
    // An embedded tab is named like a link (GP-120: Scheduling's Crew settings asked for the retired `crews` tab and got My settings).
    if (embeddedSettings) Object.assign(embeddedRoute, normalizeSettingsLocation(embeddedRoute));
    const readSettingsRoute = () => {
      if (embeddedSettings) return { ...embeddedRoute };
      try {
        const route = window.Portal?.navigation?.read?.();
        const params = new URLSearchParams(window.location.search || '');
        return normalizeSettingsLocation({
          sub: String(route?.sub || params.get('sub') || '').trim(),
          workflow: String(route?.workflow || params.get('workflow') || '').trim(),
          workflowStep: String(route?.workflow_step || params.get('workflow_step') || '').trim(),
          settingsView: String(route?.settingsView || '').trim(),
          settingsEntity: String(route?.settingsEntity || '').trim(),
          scopeTemplateView: String(route?.scopeTemplateView || '').trim(),
          terminologyQuery: String(route?.terminologyQuery || '').trim(),
          terminologySection: String(route?.terminologySection || '').trim(),
          terminologyStatus: String(route?.terminologyStatus || '').trim()
        });
      } catch(e) {
        return { sub:'', workflow:'', workflowStep:'', settingsView:'', settingsEntity:'', scopeTemplateView:'', terminologyQuery:'', terminologySection:'', terminologyStatus:'' };
      }
    };
    const writeSettingsRoute = (patch = {}, options = {}) => {
      if (embeddedSettings) {
        Object.assign(embeddedRoute, patch);
        return { ...embeddedRoute };
      }
      if (window.Portal?.navigation?.write) {
        return window.Portal.navigation.write({ tab:'company_settings', ...patch }, {
          history:options.history || 'replace',
          source:options.source || 'company-settings',
          ownedKeys:options.ownedKeys || ['sub', 'settingsView', 'settingsEntity', 'scopeTemplateView', 'terminologyQuery', 'terminologySection', 'terminologyStatus', 'workflow', 'workflow_step']
        });
      }
      return window.Portal?.routeState?.set?.({ tab:'company_settings', ...patch }, { history:options.history || 'replace' });
    };
    // Settings › Feedback only showed the Feedback app again and is gone (GP-587): its old links open the app.
    const openFeedbackAppFor = (location = {}) => {
      if (embeddedSettings || location.sub !== 'feedback') return false;
      const navigation = window.Portal?.navigation;
      if (!navigation?.replace || !window.Portal?.tabs?.list?.().some((tab) => tab.id === 'feedback')) return false;
      const feedbackView = ['responses', 'delivery', 'workflow'].includes(location.settingsView) ? location.settingsView : null;
      navigation.replace({ tab:'feedback', sub:null, settingsView:null, settingsEntity:null, feedbackView }, { source:'feedback-settings-moved' });
      void navigation.applyCurrent?.({ source:'feedback-settings-moved', force:true });
      return true;
    };
    // Settings › Forms and Workflows is Templates › Forms since GP-728: its old links (and a form in them) open there.
    const openFormsTemplatesFor = (location = {}) => {
      if (embeddedSettings || location.sub !== 'forms' || location.settingsView === 'email') return false;
      const navigation = window.Portal?.navigation;
      if (!navigation?.replace || !window.Portal?.tabs?.list?.().some((tab) => tab.id === 'documents_studio')) return false;
      const formId = String(location.settingsEntity || '').startsWith('form:') ? String(location.settingsEntity) : null;
      navigation.replace({ tab:'documents_studio', sub:null, settingsView:null, settingsEntity:null, studioSection:'forms', studioFolder:null, studioDocument:formId }, { source:'forms-settings-moved' });
      void navigation.applyCurrent?.({ source:'forms-settings-moved', force:true });
      return true;
    };
    const initialRoute = readSettingsRoute();
    if (initialRoute.sub === 'feedback') Promise.resolve().then(() => openFeedbackAppFor(initialRoute));
    if (initialRoute.sub === 'forms') Promise.resolve().then(() => openFormsTemplatesFor(initialRoute));
    if (initialRoute.sub === 'proposals') initialRoute.sub = 'documents';
    // Payments used to be a broad Settings category. Preserve old links while
    // keeping Money as the one canonical category going forward.
    if (initialRoute.sub === 'payments') {
      initialRoute.sub = 'money';
      initialRoute.settingsView = initialRoute.settingsView || 'payments';
    }
    if (embeddedSettings && tabAllowed(embeddedRoute.sub)) viewState.activeTab = embeddedRoute.sub;
    if (initialRoute.sub && tabAllowed(initialRoute.sub)) viewState.activeTab = initialRoute.sub;
    let activeTab = tabAllowed(viewState.activeTab) ? viewState.activeTab : defaultActiveTab;
    viewState.activeTab = activeTab;
    const liveTheme = currentThemeSnapshot();
    state = {
      id:null,
      name: String(window.__APP?.userCompany || '').trim(),
      logo:liveTheme?.logo || null,
      primary:liveTheme?.primary || DEFAULT_PRIMARY,
      secondary:liveTheme?.secondary || DEFAULT_SECONDARY,
      palette:normalizeBrandPalette(null, liveTheme?.primary || DEFAULT_PRIMARY, liveTheme?.secondary || DEFAULT_SECONDARY),
      font_family:'Montserrat',
      logo_display:normalizeLogoDisplay(null),
      font_family:'Montserrat',
      company_email:'',
      company_phone:'',
      company_address:'',
      company_business_address:{ address1:'', address2:'', city:'', state:'', postal_code:'', country:'US' },
      report_general: mergeGeneralReportSettings(null),
      report_customer: mergeCustomerReportSettings(null),
      billing: {
        auto_topup: {
          enabled: false,
          threshold_dollars: BILL_DEFAULT_THRESHOLD,
          topup_dollars: BILL_DEFAULT_TOPUP
        },
        stripe: {
          has_payment_method: false,
          brand: '',
          last4: '',
          exp_month: '',
          exp_year: ''
        }
      }
    };
    msState = {
      month: new Date().getMonth() + 1,
      year: new Date().getFullYear(),
      loading: false,
      data: null,
      cache: {},
    };
    injectCSS('company_settings', `
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800;900&family=Lato:wght@400;700;900&family=Montserrat:wght@400;600;700;800;900&family=Open+Sans:wght@400;700;800&family=Poppins:wght@400;600;700;800;900&family=Roboto:wght@400;700;900&family=Source+Sans+3:wght@400;700;900&display=swap');
      /* The shell (.cs-wrap, .cs-layout, .cs-sidebar, .cs-main, the list on the left) is libraries/settings-kit/kit.css. */
      /* Send a request (GP-771), beside the title. It takes no room of its own: it is drawn over the gap after the title
         and widens over whatever is there, so nothing moves. */
      .cs-heading{display:flex;align-items:center;position:relative;z-index:3}
      .cs-request{flex:0 0 36px;width:36px;margin:0 -36px 0 0;height:30px;padding:0;border:0;background:none;position:relative;cursor:pointer;-webkit-tap-highlight-color:transparent}
      .cs-request>span{position:absolute;left:4px;top:0;display:flex;align-items:center;height:30px;border-radius:999px;color:var(--fmst-faint);font-size:12.5px;font-weight:650;white-space:nowrap;transition:background-color .2s ease,color .2s ease}
      .cs-request i{width:30px;flex:none;text-align:center;font-size:14px}
      .cs-request b{max-width:0;overflow:hidden;opacity:0;font-weight:inherit;transition:max-width .26s var(--fmst-ease),opacity .18s ease,padding .26s var(--fmst-ease)}
      .cs-request:focus{outline:none}
      .cs-request:focus-visible>span{outline:2px solid var(--fmst-ink);outline-offset:1px}
      .cs-request:is(:focus-visible,[aria-expanded="true"])>span{color:var(--fmst-ink);background:var(--fmst-tint)}
      .cs-request:focus-visible b{max-width:220px;opacity:1;padding-right:13px}
      @media(hover:hover){
        .cs-request:hover>span{color:var(--fmst-ink);background:var(--fmst-tint)}
        .cs-request:is(:hover,[aria-expanded="true"]) b{max-width:220px;opacity:1;padding-right:13px}
      }
      .cs-wrap[data-size=small] .cs-request{flex-basis:44px;width:44px;margin-right:-44px;height:40px}
      .cs-wrap[data-size=small] .cs-request>span{height:40px}
      .cs-wrap[data-size=small] .cs-request i{width:40px;font-size:17px}
      @media(prefers-reduced-motion:reduce){.cs-request>span,.cs-request b{transition:none}}
      #csPaneAutomationsApp>.fmau-shell{flex:1 1 auto;min-height:0}
      #csPanePricebook.active{overflow:hidden}
      .cs-wrap #csPaneNotifications.active{box-sizing:border-box;padding:6px 26px 20px}.cs-wrap[data-size=small] #csPaneNotifications.active{padding:6px 14px 14px}
      .cs-wrap #csPanePricebook .cs-pb-tabs{flex:0 0 auto;margin:12px 14px}
      .cs-wrap #csPanePricebook [data-pb-pane="generate"]{padding:0 14px 14px;overflow:auto}
      .cs-pb-tabs{display:flex;gap:6px;margin-bottom:14px;padding:5px;border:1px solid rgba(15,23,42,.08);border-radius:12px;background:#f7f8fa;width:max-content}
      .cs-pb-tab{border:0;border-radius:9px;background:transparent;color:#667085;padding:9px 13px;font-size:12px;font-weight:900;cursor:pointer}
      .cs-pb-tab.active{background:#fff;color:#101828;box-shadow:0 1px 4px rgba(15,23,42,.12)}
      .cs-pb-generator{display:grid;grid-template-columns:minmax(300px,420px) minmax(0,1fr);gap:16px;align-items:start}
      .cs-pb-gen-card{border:1px solid rgba(15,23,42,.09);border-radius:14px;background:#fff;padding:18px;box-shadow:0 2px 8px rgba(15,23,42,.04)}
      .cs-pb-gen-card h3{margin:0 0 6px;font-size:16px;color:#101828}.cs-pb-gen-card p{margin:0 0 14px;color:#667085;font-size:12px;line-height:1.55}
      .cs-pb-drop{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:120px;padding:18px;border:1px dashed #b8c0cc;border-radius:12px;background:#fafbfc;text-align:center;cursor:pointer}
      .cs-pb-drop i{font-size:23px;color:var(--primary,#d93025)}.cs-pb-drop strong{font-size:13px}.cs-pb-drop span{font-size:11px;color:#667085}
      .cs-pb-file-list{display:flex;flex-direction:column;gap:6px;margin:10px 0}.cs-pb-file{display:flex;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:9px;background:#f7f8fa;font-size:11px;font-weight:800;color:#344054}
      .cs-pb-raw{width:100%;min-height:130px;resize:vertical;border:1px solid rgba(15,23,42,.12);border-radius:10px;padding:11px;font:12px/1.45 inherit;box-sizing:border-box}
      .cs-pb-gen-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.cs-pb-gen-btn{border:1px solid rgba(15,23,42,.12);border-radius:10px;background:#fff;padding:10px 13px;font-size:11px;font-weight:900;cursor:pointer}.cs-pb-gen-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.cs-pb-gen-btn:disabled{opacity:.55;cursor:not-allowed}
      .cs-pb-results{display:flex;flex-direction:column;gap:8px}.cs-pb-result{display:grid;grid-template-columns:24px minmax(0,1fr) 90px 72px;gap:10px;align-items:center;padding:11px;border:1px solid rgba(15,23,42,.08);border-radius:11px}.cs-pb-result strong{display:block;font-size:12px;color:#101828}.cs-pb-result span{display:block;font-size:10px;color:#667085;margin-top:3px}.cs-pb-result input[type=number],.cs-pb-result select{width:100%;border:1px solid rgba(15,23,42,.12);border-radius:8px;padding:7px;font-size:11px;box-sizing:border-box}
      .cs-pb-empty{padding:44px 20px;text-align:center;border:1px dashed rgba(15,23,42,.14);border-radius:12px;color:#667085;font-size:12px}.cs-pb-warning{margin-top:10px;padding:9px 11px;border-radius:9px;background:#fffaeb;color:#7a4d00;font-size:11px;line-height:1.45}
      @media(max-width:900px){.cs-pb-generator{grid-template-columns:1fr}.cs-pb-result{grid-template-columns:24px minmax(0,1fr);}.cs-pb-result input[type=number],.cs-pb-result select{grid-column:2}}
      [data-settings-subtabs-source]{display:none!important}
      .my-settings-shell{width:100%;max-width:none;display:grid;gap:16px}.my-settings-hero{display:flex;align-items:center;gap:13px;padding:4px 0 10px}.my-settings-icon{width:42px;height:42px;border-radius:12px;background:var(--ch-accent-soft,rgba(var(--primary-rgb,217,48,37),.08));color:var(--primary-readable,var(--primary,#d93025));display:grid;place-items:center;font-size:17px}.my-settings-hero h3{margin:0;font-size:18px}.my-settings-hero p{margin:3px 0 0;color:#667085;font-size:12px;font-weight:750}.my-settings-group{width:100%;border:1px solid #e4e7ec;border-radius:13px;padding:15px;display:grid;gap:14px}.my-settings-group h4{margin:0;font-size:13px}.my-settings-row{display:grid;grid-template-columns:minmax(0,1fr) 280px;column-gap:32px;align-items:center}.my-settings-row>span:first-child{text-align:left}.my-settings-row>.cs-in,.my-settings-row>span:last-child{width:280px;justify-self:end}.my-settings-row strong{display:block;font-size:12px;color:#344054}.my-settings-row small{display:block;margin-top:3px;color:#667085;font-size:10.5px;line-height:1.4;font-weight:700}.my-settings-range{display:grid;grid-template-columns:minmax(0,1fr) 48px;gap:10px;align-items:center}.my-settings-range input{width:100%;accent-color:var(--primary-readable,var(--primary,#d93025));cursor:pointer}.my-settings-range output{color:#475467;font-size:11px;font-weight:950;text-align:right;font-variant-numeric:tabular-nums}.my-settings-status{min-height:18px;color:#667085;font-size:11px;font-weight:800}@media(max-width:700px){.my-settings-row{grid-template-columns:1fr;row-gap:10px}.my-settings-row>.cs-in,.my-settings-row>span:last-child{width:100%}}
      .cs-settings-search>i{position:absolute;left:11px;top:50%;transform:translateY(-50%);font-size:12px;color:#98a2b3;pointer-events:none}
      .cs-settings-search input{width:100%;height:36px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:0 32px 0 32px;color:#101828;font:850 12px/1 inherit;outline:none}
      .cs-settings-search input:focus{border-color:rgba(var(--primary-rgb,217,48,37),.42);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}
      .cs-settings-search input::-webkit-search-cancel-button{display:none;-webkit-appearance:none}
      .cs-settings-search-clear{position:absolute;right:4px;top:4px;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#98a2b3;cursor:pointer;display:none;place-items:center}
      .cs-settings-search.has-value .cs-settings-search-clear{display:grid}
      .cs-settings-search-results{position:fixed;inset:auto;z-index:10000;box-sizing:border-box;margin:0;padding:6px;min-height:0;overflow-y:auto;overscroll-behavior:contain;display:grid;align-content:start;gap:3px;border:1px solid #d0d5dd;border-radius:12px;background:#fff;color:#344054;box-shadow:0 12px 32px rgba(16,24,40,.2);font-family:inherit}
      .cs-settings-search-results[hidden]{display:none}
      .cs-settings-result-description{display:block;font-size:11px;font-weight:400;line-height:1.4;color:#667085;white-space:normal;overflow-wrap:anywhere}
      .cs-settings-result{width:100%;border:0;border-radius:10px;background:transparent;padding:9px 10px;text-align:left;display:grid;gap:2px;cursor:pointer;color:#344054}
      .cs-settings-result:hover,.cs-settings-result[aria-selected="true"]{background:#eef2f6;outline:none}
      .cs-settings-result strong{font-size:11.5px;font-weight:950;line-height:1.25}
      .cs-settings-result small{font-size:10px;font-weight:800;color:#667085}
      .cs-settings-empty{padding:16px 10px;color:#98a2b3;font-size:11px;font-weight:850;text-align:center}
      .cfg-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin-top:12px}
      .cfg-option{border:1px solid #d8dde6;background:#fff;border-radius:14px;padding:14px;text-align:left;cursor:pointer;display:grid;gap:6px;transition:.14s ease;color:#111827}
      .cfg-option:hover{border-color:rgba(var(--primary-rgb,217,48,37),.35);box-shadow:0 10px 24px rgba(15,23,42,.06)}
      .cfg-option.active{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.06);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}
      .cfg-option strong{font-size:13px;font-weight:1000}
      .cfg-option span{font-size:12px;font-weight:800;color:#667085;line-height:1.45}
      .cfg-actions{display:flex;align-items:center;gap:10px;margin-top:14px}
      .li-emailBox{ display:flex; flex-direction:column; gap:9px; padding:14px; border:1px solid var(--border,#dadce0); border-radius:14px; background:#f8fafc; }
      .li-emailCopyBox{ display:grid; grid-template-columns:1fr 44px; align-items:stretch; border:1px solid #d1d5db; border-radius:10px; background:#fff; overflow:hidden; }
      .li-emailText{ font-size:18px; font-weight:1000; color:#111827; overflow-wrap:anywhere; }
      .li-copyIcon{ border:0; border-left:1px solid #e5e7eb; background:#fff; color:#344054; display:grid; place-items:center; cursor:pointer; font-size:15px; }
      .li-copyIcon:hover{ background:#f8fafc; color:var(--primary-readable,var(--primary,#d93025)); }
      .li-emailCopyBox .li-emailText{ padding:12px 13px; font-size:15px; line-height:1.25; }
      .li-muted{ color:#6b7280; font-size:12px; font-weight:800; line-height:1.45; }
      .li-actions{ display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; }
      .storage-card{display:grid;gap:18px}
      .storage-hero{border:1px solid #eaecf0;border-radius:16px;background:#fff;padding:18px;display:grid;gap:14px}
      .storage-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
      .storage-total{font-size:28px;font-weight:1000;color:#101828;line-height:1}.storage-total span{font-size:13px;color:#667085;font-weight:850}
      .storage-bar{height:14px;border-radius:999px;background:#eef2f7;overflow:hidden;border:1px solid #e4e7ec}
      .storage-bar-fill{height:100%;width:0;background:var(--primary,#d93025);border-radius:999px;transition:width .2s ease}
      .storage-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;color:#667085;font-size:12px;font-weight:850;flex-wrap:wrap}
      .storage-trash{border:1px solid #eaecf0;border-radius:14px;background:#f8fafc;padding:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.storage-trash strong{display:block;color:#101828;font-size:14px}.storage-trash span{display:block;margin-top:3px;color:#667085;font-size:12px;font-weight:850}
      .storage-checkout-backdrop{position:fixed;inset:0;z-index:2147483300;background:rgba(15,23,42,.42);backdrop-filter:blur(5px);display:flex;align-items:center;justify-content:center;padding:18px}
      .storage-checkout-modal{width:min(560px,calc(100vw - 36px));min-height:280px;background:#fff;border:1px solid rgba(15,23,42,.1);border-radius:20px;box-shadow:0 28px 80px rgba(15,23,42,.28);display:flex;flex-direction:column;overflow:hidden}
      .storage-checkout-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:18px 18px 12px;border-bottom:1px solid #eaecf0}
      .storage-checkout-head strong{font-size:18px;font-weight:1000;color:#101828}.storage-checkout-head span{display:block;margin-top:4px;font-size:13px;font-weight:800;color:#667085;line-height:1.45}
      .storage-checkout-close{width:38px;height:38px;border-radius:13px;border:1px solid #d0d5dd;background:#fff;color:#475467;cursor:pointer}
      .storage-checkout-body{flex:1;display:flex;align-items:center;justify-content:center;padding:24px;color:#98a2b3;font-size:13px;font-weight:900;text-align:center}
      .li-subtabs{display:flex;gap:8px;flex-wrap:wrap;margin:2px 0 14px}
      .li-subtab{border:1px solid #d8dde6;background:#fff;border-radius:999px;padding:8px 11px;font-size:12px;font-weight:1000;cursor:pointer;color:#344054}
      .li-subtab.active{background:#111827;border-color:#111827;color:#fff}
      .li-panel{display:none}.li-panel.active{display:block}
      .li-split{display:grid;grid-template-columns:minmax(220px,300px) 1fr;gap:14px;align-items:start}
      .li-forms-stack{display:grid;grid-template-rows:auto minmax(0,1fr);gap:14px;height:100%;min-height:0}
      .li-list{border:1px solid #e5e7eb;border-radius:12px;background:#fff;overflow:hidden}
      .li-list.horizontal{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0}
      .li-list button{width:100%;border:0;border-bottom:1px solid #eef2f7;background:#fff;text-align:left;padding:11px 12px;cursor:pointer;font-weight:900;color:#111827}
      .li-list button.active{background:#f3f4f6}
      .li-list small{display:block;margin-top:3px;color:#667085;font-size:11px;font-weight:800}
      .li-list .li-instance-add{display:flex;align-items:center;justify-content:center;gap:8px;color:var(--primary-readable,var(--primary,#d93025));border-left:1px solid #eef2f7}
      .li-editor{display:grid;grid-template-columns:minmax(380px,420px) minmax(420px,1fr);gap:14px;align-items:stretch;height:100%;min-height:0;overflow:hidden}
      .li-editor > .cs-card{height:100%;min-height:0;max-height:100%;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;display:grid;align-content:start;gap:14px}
      .li-editor .cs-in,.li-editor textarea,.li-editor select{width:100%;max-width:100%;min-width:0;box-sizing:border-box}
      .li-editor .cs-lbl{font-size:9px;letter-spacing:.35px}
      .li-editor .cs-in{font-size:12px;padding:8px 10px;border-radius:10px;font-weight:500}
      .li-formgrid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px;min-width:0}
      .li-formgrid .wide{grid-column:1/-1}
      .li-preview{border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc;padding:14px;min-height:0;overflow:auto}
      .li-preview-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap}
      .li-device-toggle{display:inline-flex;border:1px solid #d1d5db;border-radius:10px;overflow:hidden;background:#fff}
      .li-device-toggle button{border:0;border-right:1px solid #e5e7eb;background:#fff;padding:8px 10px;font-size:12px;font-weight:1000;color:#344054;cursor:pointer}
      .li-device-toggle button:last-child{border-right:0}
      .li-device-toggle button.active{background:#111827;color:#fff}
      .li-preview-frame{margin:0 auto;transition:max-width .18s ease}
      .li-preview-frame.desktop{max-width:920px}
      .li-preview-frame.tablet{max-width:680px}
      .li-preview-frame.mobile{max-width:390px;min-height:720px}
      .li-preview-card{border-radius:12px;border:1px solid rgba(15,23,42,.12);background:#fff;box-shadow:0 12px 28px rgba(15,23,42,.10);overflow:hidden}
      .li-preview-head{padding:28px 32px 18px;display:flex;align-items:center;gap:18px}
      .li-preview-head img{height:58px;width:auto;max-width:190px;object-fit:contain;flex:0 0 auto}
      .li-preview-headText{display:grid;gap:7px;min-width:0}
      .li-preview-head h3{margin:0;font-size:30px;font-weight:1000;letter-spacing:0;line-height:1.05}
      .li-preview-head p{margin:0;font-size:14px;font-weight:800;color:#667085;line-height:1.35}
      .li-preview-body{padding:0 32px 30px;display:grid;grid-template-columns:1fr 1fr;gap:14px}
      .li-preview-body .wide{grid-column:1/-1}
      .li-preview-field{border:1px solid #d1d5db;border-radius:8px;padding:10px 11px;color:#111827;font-size:12px;font-weight:800;background:#fff}
      .li-preview-field::placeholder{color:#98a2b3}
      .li-preview-submit{display:block;width:auto;min-width:150px;margin:18px auto 0;border:0;border-radius:8px;padding:10px 18px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-weight:1000}
      .li-preview-contact{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
      .li-preview-booking{grid-column:1/-1;display:grid;grid-template-columns:minmax(260px,1.35fr) minmax(150px,.65fr);gap:18px}
      .li-preview-calendar,.li-preview-timepanel{border:1px solid #e5e7eb;border-radius:10px;background:#fff;padding:16px}
      .li-preview-month{font-size:13px;font-weight:1000;color:#111827;margin-bottom:14px}
      .li-preview-calgrid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
      .li-preview-dow{text-align:center;font-size:10px;font-weight:1000;color:#667085}
      .li-preview-day{border:0;background:#fff;border-radius:7px;padding:7px 0;text-align:center;font-size:12px;font-weight:950;color:#111827;cursor:pointer}
      .li-preview-day.muted{color:#c1c7d0}
      .li-preview-day.active{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .li-preview-mobile-days{display:none;grid-column:1/-1;gap:8px;overflow-x:auto;padding:2px calc(50% - 36px) 8px;scroll-snap-type:x proximity;scroll-behavior:smooth;mask-image:linear-gradient(to right,transparent,#000 14%,#000 86%,transparent);-webkit-mask-image:linear-gradient(to right,transparent,#000 14%,#000 86%,transparent)}
      .li-preview-daypill{border:1px solid #d1d5db;background:#fff;border-radius:10px;min-width:72px;padding:9px 10px;display:grid;gap:3px;text-align:left;scroll-snap-align:start;color:#111827;font-weight:1000}
      .li-preview-daypill span{font-size:11px;color:#667085}.li-preview-daypill b{font-size:18px;line-height:1}
      .li-preview-daypill.active{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}.li-preview-daypill.active span{color:var(--on-primary,#fff)}
      .li-preview-time-title{font-size:12px;font-weight:1000;color:#111827;margin-bottom:13px;text-align:center}
      .li-preview-slots{height:218px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:86px 6px;scroll-snap-type:y proximity;scroll-behavior:smooth;mask-image:linear-gradient(to bottom,transparent,#000 18%,#000 82%,transparent);-webkit-mask-image:linear-gradient(to bottom,transparent,#000 18%,#000 82%,transparent)}
      .li-preview-slot{border:1px solid #d1d5db;border-radius:8px;background:#fff;padding:10px;font-size:12px;font-weight:950;color:#111827;text-align:center;scroll-snap-align:center;cursor:pointer}
      .li-preview-slot.active{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .li-preview-slot[disabled]{opacity:.54;cursor:not-allowed}
      .li-preview-note{min-height:8px;margin-top:12px;font-size:11px;font-weight:800;color:#667085;line-height:1.35}
      .li-form-section{border:1px solid #e5e7eb;border-radius:12px;background:#fff;padding:14px;display:grid;gap:12px}
      .li-form-section.disabled{opacity:.52;filter:grayscale(.18)}
      .li-section-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
      .li-section-title{font-size:13px;font-weight:1000;color:#111827}
      .li-switch-row{display:flex;align-items:center;justify-content:flex-start;gap:10px}
      .li-style-custom{display:none;grid-template-columns:1fr 1fr;gap:10px;grid-column:1/-1}
      .li-style-custom.active{display:grid}
      .li-font-row{max-width:220px}
      .li-embed-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:start}
      .li-editor .li-embed-row{grid-template-columns:1fr}
      .li-inline-feedback{display:inline-flex;align-items:center;gap:7px}
      .li-day-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px}
      .li-day-button{border:1px solid #d1d5db;border-radius:10px;background:#fff;padding:10px;font-size:12px;font-weight:950;color:#344054;display:flex;align-items:center;justify-content:center;gap:8px;cursor:pointer}
      .li-day-button.active{background:var(--primary-readable,var(--primary,#d93025));border-color:var(--primary-readable,var(--primary,#d93025));color:#fff}
      .li-day-specific{display:none;border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc;padding:12px;margin-top:10px;gap:8px}
      .li-day-specific.active{display:grid}
      .li-day-row{display:grid;grid-template-columns:minmax(110px,1fr) minmax(120px,.8fr) minmax(120px,.8fr);gap:8px;align-items:center}
      .li-day-row.disabled{opacity:.48}
      .li-day-row-title{font-size:12px;font-weight:1000;color:#111827}
      .li-schedule-settings{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;align-items:end;margin-bottom:12px}
      .li-schedule-window{display:grid;grid-template-columns:minmax(170px,.85fr) minmax(220px,1.15fr);gap:12px;align-items:stretch;margin-bottom:12px}
      .li-schedule-stack{display:grid;gap:10px}
      .li-code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;border:1px solid #d1d5db;border-radius:8px;background:#0f172a;color:#e2e8f0;padding:10px;min-height:94px;font-size:11px;line-height:1.45;resize:vertical;box-sizing:border-box;width:100%;max-width:100%}
      .li-toggleRow{display:flex;align-items:center;justify-content:space-between;gap:14px;border:1px solid #e5e7eb;border-radius:12px;background:#fff;padding:14px}
      .li-switch{position:relative;display:inline-flex;align-items:center;width:48px;height:28px}
      /* GP-648: the checkbox covers the whole switch, so a click on the switch toggles it even when the switch is not inside a <label>. */
      .li-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;z-index:1}
      .li-switch input:disabled{cursor:default}
      .li-slider{position:absolute;cursor:pointer;inset:0;background:#cbd5e1;border-radius:999px;transition:.16s}
      .li-slider:before{content:"";position:absolute;width:22px;height:22px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.16s;box-shadow:0 1px 4px rgba(0,0,0,.25)}
      .li-switch input:checked + .li-slider{background:var(--primary,#d93025)}
      .li-switch input:checked + .li-slider:before{transform:translateX(20px)}
      .li-preview-frame.mobile .li-preview-head{display:grid;gap:10px;padding:22px 20px 14px}
      .li-preview-frame.mobile .li-preview-head img{height:48px;width:auto;max-width:160px}
      .li-preview-frame.mobile .li-preview-body{grid-template-columns:1fr;padding:0 20px 22px}
      .li-preview-frame.mobile .li-preview-contact,.li-preview-frame.mobile .li-preview-booking{grid-template-columns:1fr}
      .li-preview-frame.mobile .li-preview-calendar{display:none}
      .li-preview-frame.mobile .li-preview-mobile-days{display:flex}
      .li-preview-frame.mobile .li-preview-slots{height:210px}
      .li-preview-frame.mobile .li-preview-head h3{font-size:24px}
      .li-preview-frame.tablet .li-estimate-card{min-height:560px;margin:10px;padding:26px 28px}
      .li-preview-frame.tablet .li-estimate-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
      .li-preview-frame.tablet .li-estimate-image-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
      .li-preview-frame.tablet .li-estimate-results{grid-template-columns:1fr}
      .li-preview-frame.tablet .li-estimate-addressbar{left:18px;right:18px;top:18px}
      .li-preview-frame.mobile .li-estimate-shell{border-radius:12px}
      .li-preview-frame.mobile .li-estimate-shell{min-height:720px}
      .li-preview-frame.mobile .li-estimate-card{min-height:720px;margin:0;padding:20px 18px;border-radius:12px}
      .li-preview-frame.mobile .li-estimate-card:before{width:160px;height:160px;right:-70px;bottom:-80px}
      .li-preview-frame.mobile .li-estimate-brand{min-height:640px;gap:14px}
      .li-preview-frame.mobile .li-estimate-brand img{max-height:46px;max-width:170px}
      .li-preview-frame.mobile .li-estimate-brand h3,.li-preview-frame.mobile .li-estimate-title{font-size:23px;line-height:1.12}
      .li-preview-frame.mobile .li-estimate-brand p,.li-preview-frame.mobile .li-estimate-sub{font-size:13px;line-height:1.45}
      .li-preview-frame.mobile .li-estimate-primary{width:100%;min-width:0;padding:12px 16px}
      .li-preview-frame.mobile .li-estimate-body{gap:15px}
      .li-preview-frame.mobile .li-estimate-grid{grid-template-columns:1fr;gap:9px}
      .li-preview-frame.mobile .li-estimate-choice{min-height:82px;padding:13px 14px;grid-template-columns:auto 1fr;align-items:center;align-content:center}
      .li-preview-frame.mobile .li-estimate-choice i{margin:0;font-size:18px}
      .li-preview-frame.mobile .li-estimate-choice b{font-size:14px}
      .li-preview-frame.mobile .li-estimate-choice span{grid-column:2;font-size:11px}
      .li-preview-frame.mobile .li-estimate-image-grid{grid-template-columns:1fr;gap:9px}
      .li-preview-frame.mobile .li-estimate-image-choice{height:112px}
      .li-preview-frame.mobile .li-estimate-map-wrap{height:520px}
      .li-preview-frame.mobile .li-estimate-addressbar{left:12px;right:12px;top:12px;grid-template-columns:1fr;gap:8px}
      .li-preview-frame.mobile .li-estimate-addressbar input{padding:12px;font-size:13px}
      .li-preview-frame.mobile .li-estimate-mask-preview span{font-size:12px;padding:10px 12px}
      .li-preview-frame.mobile .li-estimate-form,.li-preview-frame.mobile .li-estimate-results{grid-template-columns:1fr}
      .li-preview-frame.mobile .li-estimate-result-card,.li-preview-frame.mobile .li-estimate-summary{padding:14px}
      .li-preview-frame.mobile .li-estimate-price{font-size:23px}
      .li-preview-frame.mobile .li-estimate-top{margin-bottom:12px}
      .li-preview-frame.mobile .li-estimate-progress{margin-bottom:14px}
      .li-preview-card,.li-estimate-shell{font-family:var(--li-preview-font,Montserrat,Arial,sans-serif)}
      .li-preview-card :where(input,textarea,button,select,h3,p,div,span,b,label),.li-estimate-shell :where(input,textarea,button,select,h3,p,div,span,b,label){font-family:inherit}
      .li-preview-card :where(input,textarea,p,div,span,label),.li-estimate-shell :where(input,textarea,p,div,span,label){font-weight:400!important}
      .li-preview-card :where(h3,b),.li-estimate-shell :where(h3,b){font-weight:500!important}
      .li-preview-card :where(button),.li-estimate-shell :where(button){font-weight:500!important}
      .li-estimate-shell{--ie-primary:var(--primary-readable,var(--primary,#d93025));--ie-text:#111827;--ie-muted:#667085;color:var(--ie-text);background:#f6f7f9;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden}
      .li-estimate-card{min-height:610px;background:#fff;border-radius:14px;margin:14px;padding:30px 42px;position:relative;overflow:hidden}
      .li-estimate-card:before{content:"";position:absolute;inset:auto -80px -120px auto;width:270px;height:270px;border-radius:50%;background:color-mix(in srgb,var(--ie-primary) 13%,transparent);pointer-events:none}
      .li-estimate-top{display:flex;align-items:center;gap:10px;margin-bottom:18px;position:relative;z-index:1}
      .li-estimate-back{width:32px;height:32px;border:0;border-radius:9px;background:#f3f4f6;color:#111827;display:grid;place-items:center;cursor:pointer}
      .li-estimate-step{font-size:13px;font-weight:950;color:#5f6b7a}
      .li-estimate-brand{display:grid;place-items:center;gap:18px;text-align:center;min-height:500px;position:relative;z-index:1}
      .li-estimate-brand img{max-height:58px;max-width:220px;object-fit:contain}
      .li-estimate-brand h3,.li-estimate-title{margin:0;font-size:30px;line-height:1.08;font-weight:1000;letter-spacing:0;color:var(--ie-text)}
      .li-estimate-brand p,.li-estimate-sub{margin:0;color:var(--ie-muted);font-size:15px;font-weight:800;line-height:1.5;max-width:520px}
      .li-estimate-primary{border:0;border-radius:999px;background:var(--ie-primary);color:#fff;padding:13px 32px;font-weight:1000;font-size:14px;cursor:pointer;display:inline-flex;gap:10px;align-items:center;justify-content:center;min-width:190px}
      .li-estimate-primary.ghost{background:#fff;color:var(--ie-primary);border:2px solid var(--ie-primary)}
      .li-estimate-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;position:relative;z-index:1}
      .li-estimate-choice{border:1px solid #dfe3e8;border-radius:10px;background:#fff;min-height:132px;padding:18px;text-align:left;display:grid;align-content:center;gap:7px;cursor:pointer;color:#111827;transition:.15s ease}
      .li-estimate-choice:hover,.li-estimate-choice.active{border-color:var(--ie-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--ie-primary) 14%,transparent)}
      .li-estimate-choice i{font-size:21px;color:var(--ie-primary);margin-bottom:8px}
      .li-estimate-choice b{font-size:17px;font-weight:1000}
      .li-estimate-choice span{font-size:12px;font-weight:800;color:#5f6b7a;line-height:1.4}
      .li-estimate-image-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}
      .li-estimate-image-choice{height:150px;border:0;border-radius:10px;background-size:cover;background-position:center;overflow:hidden;position:relative;color:#fff;text-align:left;cursor:pointer}
      .li-estimate-image-choice:after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.05),rgba(0,0,0,.68))}
      .li-estimate-image-choice b{position:absolute;left:18px;bottom:16px;z-index:1;font-size:18px;font-weight:1000;text-shadow:0 1px 2px rgba(0,0,0,.28)}
      .li-estimate-map-wrap{height:430px;border-radius:10px;overflow:hidden;position:relative;background:#dfe7ef;border:1px solid #e5e7eb}
      .li-estimate-map{position:absolute;inset:0}
      .li-estimate-mask-preview{position:absolute;inset:0;display:grid;place-items:center;background:#eef2f7}
      .li-estimate-mask-preview img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
      .li-estimate-mask-preview .mask{opacity:.56;mix-blend-mode:multiply}
      .li-estimate-mask-preview span{position:relative;z-index:1;margin:18px;padding:12px 14px;border-radius:9px;background:rgba(255,255,255,.92);font-size:13px;font-weight:950;color:#111827;text-align:center;box-shadow:0 8px 20px rgba(15,23,42,.08)}
      .li-estimate-addressbar{position:absolute;z-index:2;left:24px;right:24px;top:24px;display:grid;grid-template-columns:1fr auto;gap:12px}
      .li-estimate-addressbar input{border:1px solid #d1d5db;border-radius:9px;padding:14px 15px;font-size:14px;font-weight:850;box-shadow:0 10px 24px rgba(15,23,42,.08)}
      .li-estimate-body{display:grid;gap:22px;position:relative;z-index:1}
      .li-estimate-form{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      .li-estimate-form .wide{grid-column:1/-1}
      .li-estimate-input{border:1px solid #d1d5db;border-radius:9px;padding:13px 14px;font-size:14px;font-weight:850}
      .li-estimate-results{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
      .li-estimate-result-card{border:1px solid #e5e7eb;border-radius:12px;background:#fff;padding:18px;box-shadow:0 12px 28px rgba(15,23,42,.06)}
      .li-estimate-price{font-size:28px;font-weight:1000;color:var(--ie-primary);margin:8px 0}
      .li-estimate-summary{border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc;padding:18px;display:grid;gap:10px;font-size:13px;font-weight:850;color:#344054}
      .li-estimate-summary div{display:flex;justify-content:space-between;gap:10px}
      .li-estimate-progress{height:7px;background:#eef2f7;border-radius:999px;overflow:hidden;margin:0 0 18px}
      .li-estimate-progress span{display:block;height:100%;background:var(--ie-primary);border-radius:inherit;transition:width .18s ease}
      .li-estimate-note{font-size:12px;font-weight:800;color:#667085;line-height:1.45}
      .li-estimate-config{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
      .li-pricing-table{display:grid;gap:6px;min-width:0}
      .li-pricing-row{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.9fr) minmax(0,.7fr) minmax(0,.7fr);gap:6px;align-items:center;min-width:0}
      .li-pricing-row.head,.li-option-row.head{align-items:center;color:#667085;font-size:10px;font-weight:1000;letter-spacing:.4px;text-transform:uppercase}
      .li-pricing-row.head div,.li-option-row.head div{padding:0 2px}
      .li-pricing-row .cs-in,.li-option-row .cs-in{padding:8px 9px;border-radius:9px;font-size:12px}
      .li-page-builder{display:grid;gap:10px}
      .li-page-nav{display:flex;align-items:center;gap:5px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;padding:5px;min-width:0}
      .li-page-nav-main{display:flex;align-items:center;gap:1px;flex:1;min-width:0;overflow:hidden}
      .li-page-arrow,.li-page-num{border:0;background:transparent;color:#344054;font-size:12px;font-weight:1000;cursor:pointer;flex:0 0 auto;border-radius:6px}
      .li-page-arrow{width:24px;height:24px;display:grid;place-items:center}
      .li-page-num{min-width:22px;height:24px;padding:0 4px}
      .li-page-num.active{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .li-page-num:disabled,.li-page-nav button:disabled{opacity:.45;cursor:not-allowed}
      .li-page-editor{border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc;padding:12px;display:grid;gap:10px;min-height:390px;align-content:start}
      .li-page-editor-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .li-page-editor-title{font-size:12px;font-weight:1000;color:#111827}
      .li-option-grid{display:grid;gap:6px;min-width:0}
      .li-option-row{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.2fr);gap:6px;align-items:center;min-width:0}
      .li-option-row.image{grid-template-columns:84px minmax(0,.9fr) minmax(0,1.15fr) auto}
      .li-option-thumb{width:40px;height:34px;border-radius:8px;background:#e5e7eb center/cover no-repeat;border:1px solid #d1d5db}
      .li-option-upload{position:relative;overflow:hidden;white-space:nowrap}
      .li-option-upload input{position:absolute;inset:0;opacity:0;cursor:pointer}
      .li-option-enabled{display:flex;align-items:center;gap:5px;font-size:11px;color:#667085}
      @media(max-width:900px){.li-estimate-card{padding:24px 20px;margin:10px;min-height:560px}.li-estimate-addressbar,.li-estimate-results,.li-estimate-form{grid-template-columns:1fr}.li-estimate-title,.li-estimate-brand h3{font-size:25px}.li-estimate-map-wrap{height:390px}}
      @media(max-width:1200px){.li-forms-stack,.li-editor{height:auto}.li-editor{grid-template-columns:1fr}.li-editor > .cs-card{overflow:visible}}
      @media(max-width:900px){.li-split,.li-schedule-settings,.li-schedule-window,.li-preview-body,.li-preview-contact,.li-preview-booking,.li-style-custom,.li-embed-row{grid-template-columns:1fr}.li-preview{position:static}.li-formgrid{grid-template-columns:1fr}.li-preview-head h3{font-size:24px}}
      /* GP-617: this stylesheet stays on the page after Settings closes; scoped to the settings shell so the pill row
       * never restyles an app's own row that shares a class (the CRM app's settings tabs, the Contacts header). */
      :where(.cs-wrap) .fm-settings-subtabs,:where(.cs-wrap) .crm-subtabs,:where(.cs-wrap) .cti-subtabs,:where(.cs-wrap) .fb-subtabs,:where(.cs-wrap) .lc-subtabs,:where(.cs-wrap) .fmcos-tabs,:where(.cs-wrap) .cu-subnav,:where(.cs-wrap) .wf-subtabs,:where(.cs-wrap) .cs-pb-tabs,:where(.cs-wrap) .li-subtabs,:where(.cs-wrap) .cap-views{display:flex;align-items:center;gap:4px;width:max-content;max-width:100%;margin:0 0 18px;padding:4px;border:1px solid #e4e7ec;border-radius:999px;background:#f5f7fa;overflow-x:auto;box-sizing:border-box}
      :where(.cs-wrap) .fm-settings-subtab,:where(.cs-wrap) .crm-subtab,:where(.cs-wrap) .cti-subtab,:where(.cs-wrap) .fb-subtabs>button,:where(.cs-wrap) .lc-subtabs>button,:where(.cs-wrap) .fmcos-tab,:where(.cs-wrap) .cu-subtab,:where(.cs-wrap) .wf-subtab,:where(.cs-wrap) .cs-pb-tab,:where(.cs-wrap) .li-subtab,:where(.cs-wrap) .cap-views>button{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;margin:0!important;padding:8px 13px!important;border:0!important;border-radius:999px!important;background:transparent!important;color:#667085!important;box-shadow:none!important;font:850 11.5px/1 inherit!important;white-space:nowrap;cursor:pointer}
      :where(.cs-wrap) .fm-settings-subtab.active,:where(.cs-wrap) .crm-subtab.active,:where(.cs-wrap) .cti-subtab.active,:where(.cs-wrap) .fb-subtabs>button.on,:where(.cs-wrap) .lc-subtabs>button.on,:where(.cs-wrap) .fmcos-tab.active,:where(.cs-wrap) .cu-subtab.active,:where(.cs-wrap) .wf-subtab.active,:where(.cs-wrap) .cs-pb-tab.active,:where(.cs-wrap) .li-subtab.active,:where(.cs-wrap) .cap-views>button.active{background:#fff!important;color:#101828!important;box-shadow:0 1px 4px rgba(16,24,40,.13)!important}
      .fm-settings-subtab-badge{display:inline-grid;place-items:center;min-width:19px;height:19px;padding:0 5px;border-radius:999px;background:#eaecf0;color:#475467;font-size:9px;font-weight:950}
      /* The shared shell owns page titles. Keep controls in legacy headers,
         but remove their duplicate category/view heading copy. */
      .my-settings-hero,.fb-head-copy,.lc-head-copy,.chs-head-copy,.eqs-head-copy,.crm-settings .crm-head>div:first-child,.crm-call-top>div:first-child,.cti-head>div:first-child,.au-picker-head>div:first-child,.pycfg-head>div:first-child,.dm-page>.dm-hero>div:first-child,.cap-wrap>div:first-child{display:none!important}
      .cs-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:12px}
      .cs-section-head h3{margin:0;font-size:18px;font-weight:1000;color:#101828;letter-spacing:0}
      .cs-section-head p{margin:4px 0 0;color:#667085;font-size:13px;font-weight:800;line-height:1.4}
      .cs-subcard{border:1px solid #e4e7ec;border-radius:14px;background:#fff;padding:14px;box-shadow:0 10px 24px rgba(15,23,42,.04)}
      .cs-field{display:grid;gap:6px;min-width:0;color:#667085;font-size:10px;font-weight:1000;letter-spacing:.04em;text-transform:uppercase}
      .cs-field span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .cs-field input,.cs-field select,.cs-field textarea{width:100%;min-width:0;max-width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#101828;font-size:13px;font-weight:850;letter-spacing:0;text-transform:none;outline:none}
      .cs-field input,.cs-field select{height:38px;padding:0 10px}
      .cs-field textarea{padding:10px;resize:vertical;min-height:72px;line-height:1.35}
      .cs-field input:focus,.cs-field select:focus,.cs-field textarea:focus{border-color:rgba(var(--primary-rgb,217,48,37),.42);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.09)}
      .cs-field.compact{max-width:220px}
      .cs-btn.icon{width:34px;height:34px;padding:0;border-radius:10px;align-items:center;justify-content:center;background:#fff;border:1px solid #d0d5dd;color:#475467;box-shadow:none}
      #csPaneCrews{position:relative}
      .crews-page{max-width:1180px;margin:0 auto;display:grid;gap:10px;padding-top:10px}
      .crews-page-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0}
      .crews-page-head h3{margin:0;font-size:22px;font-weight:1000;color:#101828}
      .crews-page-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
      .crews-status{min-height:18px;color:#667085;font-size:12px;font-weight:850}
      .crews-status:empty{display:none}
      .crews-list{display:grid;gap:12px}
      .crew-settings-card{display:grid;gap:0;overflow:hidden;padding:0;border-radius:16px}
      .crew-settings-card.archived{opacity:.72}
      .crew-card-header{min-height:62px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-bottom:1px solid #edf0f4;background:#fbfcfe;box-sizing:border-box}
      .crew-card-title{display:grid;grid-template-columns:minmax(220px,340px) auto;align-items:center;gap:10px;min-width:0}
      .crew-card-title .cs-field{gap:3px}
      .crew-card-title .cs-field input{height:34px;font-size:15px;font-weight:1000}
      .crew-card-badges{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
      .crew-badge{height:24px;border:1px solid rgba(15,23,42,.10);border-radius:999px;background:#fff;color:#475467;display:inline-flex;align-items:center;gap:5px;padding:0 8px;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap}
      .crew-card-actions{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap}
      .crew-card-body{display:grid;grid-template-columns:minmax(250px,310px) minmax(0,1fr);gap:0;align-items:stretch}
      .crew-settings-card.newly-created{animation:crewNewCardIn .42s cubic-bezier(.2,.8,.2,1)}
      @keyframes crewNewCardIn{from{opacity:0;transform:translateY(-18px) scale(.985)}to{opacity:1;transform:translateY(0) scale(1)}}
      .crew-side{border-right:1px solid #edf0f4;background:#fff;padding:14px;display:grid;align-content:start;gap:12px}
      .crew-main{padding:14px;display:grid;grid-template-rows:minmax(0,1fr);gap:12px;background:#fff;align-content:start}
      .crew-panel{border:1px solid #e4e7ec;border-radius:13px;background:#fff;padding:12px;display:grid;gap:10px;align-content:start}
      .crew-panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .crew-panel-title{font-size:12px;font-weight:1000;color:#101828;text-transform:uppercase;letter-spacing:.04em}
      .crew-rate-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;align-items:end}
      .crew-side .crew-rate-grid{grid-template-columns:1fr}
      .crew-member-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .crew-member-head strong{font-size:13px;font-weight:1000;color:#101828}
      .crew-pay-mode{display:flex;align-items:center;gap:6px;border:1px solid rgba(15,23,42,.10);background:#f8fafc;border-radius:12px;padding:4px;width:100%;max-width:100%}
      .crew-pay-mode button{height:30px;border:0;border-radius:9px;background:transparent;color:#667085;font-size:11px;font-weight:1000;padding:0 10px;cursor:pointer}
      .crew-pay-mode button{flex:1}
      .crew-pay-mode button.active{background:#fff;color:#101828;box-shadow:0 1px 4px rgba(15,23,42,.10)}
      .crew-labor-panel{min-height:100%;grid-template-rows:auto minmax(0,1fr)}
      .crew-member-list{display:grid;align-content:start;gap:7px;min-height:0;overflow:visible}
      .crew-member-row{display:grid;grid-template-columns:minmax(150px,1.2fr) minmax(116px,.8fr) minmax(116px,.75fr) minmax(94px,.6fr) 94px 34px;gap:8px;align-items:end;border:1px solid rgba(15,23,42,.08);border-radius:11px;padding:9px;background:#fbfcfe}
      .crew-member-details{grid-column:1/-1;display:none;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;border-top:1px solid rgba(15,23,42,.08);padding-top:9px;margin-top:1px}
      .crew-member-row.open .crew-member-details{display:grid}
      .crew-member-row.crew-pay .member-pay-field{display:none}
      .crew-panel.hidden,.crew-rate-grid.hidden,.crew-pay-field.hidden,.member-pay-field.hidden,.role-pay-field.hidden{display:none}
      .crew-piece-placeholder{height:38px;border:1px dashed rgba(15,23,42,.18);border-radius:10px;background:#f8fafc;color:#475467;font-size:12px;font-weight:950;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:not-allowed}
      .crews-page-actions [data-open-advanced-settings]{min-width:162px}
      .crew-advanced-page{max-width:1180px;margin:0 auto;display:grid;gap:12px;padding-top:10px}
      .crew-advanced-page-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0}
      .crew-advanced-title{display:grid;gap:2px;min-width:0}
      .crew-advanced-title h3{margin:0;font-size:22px;font-weight:1000;color:#101828}
      .crew-advanced-body{display:grid;gap:14px;align-content:start}
      .crew-advanced-section{border:1px solid #e4e7ec;border-radius:13px;background:#fff;padding:14px;display:grid;gap:10px}
      .crew-advanced-section h4{margin:0;font-size:13px;font-weight:1000;color:#101828;text-transform:uppercase;letter-spacing:.04em}
      .crew-advanced-status{font-size:12px;font-weight:850;color:#667085;min-height:18px}
      .crew-advanced-status:empty{display:none}
      .crew-role-row{display:grid;grid-template-columns:minmax(140px,1fr) minmax(110px,.65fr) minmax(88px,.5fr) minmax(96px,.55fr) minmax(96px,.55fr) minmax(80px,.45fr) 34px;gap:8px;align-items:end;border:1px solid rgba(15,23,42,.08);border-radius:11px;padding:9px;background:#fbfcfe}
      .crew-role-toggle{height:38px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#475467;font-size:11px;font-weight:1000;display:flex;align-items:center;justify-content:center;gap:6px;cursor:pointer}
      .crew-role-toggle.active{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.07);color:var(--primary-readable,var(--primary,#d93025))}
      #csPaneCrews h4{font-size:13px;font-weight:1000;color:#667085;text-transform:uppercase;letter-spacing:.04em}
      @media(max-width:1180px){.crew-card-body{grid-template-columns:1fr}.crew-side{border-right:0;border-bottom:1px solid #edf0f4}.crew-card-title{grid-template-columns:1fr}.crew-member-row{grid-template-columns:repeat(2,minmax(0,1fr)) 94px 34px}.crew-role-row{grid-template-columns:repeat(3,minmax(0,1fr)) 34px}.crew-member-details{grid-template-columns:repeat(2,minmax(0,1fr))}.crew-member-row .cs-btn.icon{align-self:end}.crew-rate-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:760px){.crews-page-head,.crew-card-header{align-items:stretch;flex-direction:column}.crew-rate-grid,.crew-member-row,.crew-role-row{grid-template-columns:1fr}.cs-field.compact{max-width:none}.crew-member-row .cs-btn.icon,.crew-role-row .cs-btn.icon{width:100%}.crew-card-actions{justify-content:stretch}.crew-card-actions .cs-btn{justify-content:center;flex:1}}
      .cs-grid{ display:grid; grid-template-columns: 1.2fr 0.8fr; gap: 14px; }
      @media (max-width: 860px){ .cs-grid{ grid-template-columns: 1fr; } }
      .cs-row{ display:flex; flex-direction:column; gap:8px; margin-bottom: 12px; }
      .cs-lbl{ font-size:11px; font-weight:950; color:#777; letter-spacing:.5px; text-transform:uppercase; }
      .cs-in{ border: 1px solid rgba(0,0,0,0.14); border-radius: 14px; padding: 12px 12px; font-weight: 850; font-size: 14px; outline:none; box-sizing:border-box; max-width:100%; }
      .cs-in:focus{ border-color:var(--primary-readable, var(--primary,#d93025)); box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),0.12); }
      .cs-colorline{ display:flex; align-items:center; gap: 12px; }
      .cs-color{ width:46px; height:36px; border-radius:12px; border:1px solid rgba(0,0,0,0.18); background:#fff; padding:0; cursor:pointer; }
      .cs-chip{
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:8px 10px;
        font-weight:950;
        font-size:12px;
        background:#fff;
        display:inline-flex;
        align-items:center;
        cursor:text;
        user-select:text;
      }
      .cs-chip .hash{ opacity:.9; user-select:none; }
      .cs-chip input{
        border:0; outline:none; background:transparent;
        padding:0; margin:0;
        width: 6.2ch;
        font: inherit; font-weight: inherit; font-size: inherit;
        color: inherit;
        user-select:text;
        text-transform: uppercase;
      }
      .cs-previewWrap{
        border-radius:16px;
        padding:12px;
        border:1px dashed rgba(0,0,0,0.22);
        background: rgba(0,0,0,0.02);
      }
      .cs-page{
        width: 100%;
        aspect-ratio: 8.5 / 11;
        border-radius: 10px;
        overflow:hidden;
        background:#fff;
        position:relative;
        box-shadow: 0 18px 44px rgba(0,0,0,0.08);
      }
      .cs-barPrimary{ position:absolute; left:0; top:0; bottom:0; width: 16px; background: var(--primary,#d93025); }
      .cs-barSecondary{ position:absolute; left:16px; top:0; bottom:0; width: 3px; background: var(--secondary,#960000); }
      .cs-pageInner{ position:absolute; left: 19px; right: 0; top: 0; bottom: 0; background:#fff; }
      .cs-pageLogo{ position:absolute; left: 10px; top: 10px; width: 180px; max-height: 46px; }
      .cs-pageLogo img{ display:block; max-width:100%; max-height: 35px; }
      .cs-pageLogo.default-firstmeasure-logo{ height: 35px; }
      .cs-pageLogo.default-firstmeasure-logo img{ display:none; }
      .cs-pageLogo.default-firstmeasure-logo::before{
        content:"";
        display:block;
        width:100%;
        height:35px;
        background:var(--primary,#d93025);
        -webkit-mask:url("/images/logo_red.png") left center / contain no-repeat;
        mask:url("/images/logo_red.png") left center / contain no-repeat;
      }
      .cs-centerZone{ position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding: 18px; }
      .cs-centerZone img{ display:block; width:90%; height:auto; opacity: 0.98; }
      .cs-actions{ margin-top:12px; display:flex; gap:10px; flex-wrap:wrap; }
      .cs-btn{ border:none; border-radius:999px; padding:12px 14px; font-weight:1000; cursor:pointer; display:inline-flex; align-items:center; gap:8px; transition:.16s ease; }
      
      .cs-btn.primary{ background:var(--primary,#d93025); color:var(--on-primary, #fff); box-shadow:0 12px 26px rgba(var(--primary-rgb,217,48,37),0.22); }
      .cs-btn.ghost{ background:#fff; border:1px solid rgba(0,0,0,0.14); color:#333; }
      .cs-btn.ghost:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .cs-btn.danger{ background:#111; color:#fff; }
      .cs-note{ font-size:12px; font-weight:800; color:#777; line-height:1.4; margin-top:8px; }
      .cs-file input[type="file"]{ display:none; }
      .company-settings{display:grid;gap:12px;max-width:1180px;margin:0 auto}
      .company-settings-head{display:flex;align-items:center;justify-content:space-between;gap:16px}
      .company-settings-title h3{margin:0;color:#101828;font-size:20px;font-weight:1000}
      .company-settings-head .cs-actions{margin:0;flex-wrap:nowrap}
      .company-settings-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:14px;align-items:start}
      .company-settings-grid.without-report-preview{grid-template-columns:minmax(0,1fr)}
      .company-settings-left{display:grid;gap:10px}
      .company-brand-heading{border-top:1px solid #e4e7ec;padding-top:12px;color:#101828;font-size:13px;font-weight:1000}
      .company-font-card{max-width:calc(50% - 5px)}
      @media(max-width:700px){.company-font-card{max-width:none}}
      .company-brand-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:stretch}
      .company-brand-heading{border-top:1px solid #e4e7ec;padding-top:12px;color:#101828;font-size:13px;font-weight:1000}
      .company-font-card{max-width:calc(50% - 5px)}
      @media(max-width:700px){.company-font-card{max-width:none}}
      .company-brand-row>.company-settings-card{min-width:0}
      .company-settings-card{border:1px solid #e4e7ec;border-radius:16px;background:#fff;overflow:hidden}
      .company-settings-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 12px;border-bottom:1px solid #edf0f4;background:#fbfcfe}
      .company-settings-card-head strong{display:block;color:#101828;font-size:13px;font-weight:1000}
      .company-settings-card-head span{display:block;margin-top:2px;color:#667085;font-size:10px;font-weight:800;line-height:1.35}
      .company-settings-card-help{color:#98a2b3;font-size:11px;cursor:help}
      .company-settings-card-body{padding:10px 12px}
      .company-info-card .company-settings-card-body{padding:11px 12px}
      .company-info-grid{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(120px,.8fr);gap:9px}
      .company-info-grid .wide{grid-column:1/-1}
      .company-localization-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
      .company-localization-grid .cs-note{grid-column:1/-1}
      @media(max-width:620px){.company-localization-grid{grid-template-columns:1fr}}
      .company-info-grid .address{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(100px,.6fr);gap:8px}
      .company-info-grid .address .wide{grid-column:1/-1}
      .company-settings .cs-field{gap:4px}
      .company-settings .cs-field input{height:34px}
      .company-phone-row{display:flex;gap:6px;min-width:0;color:#101828;font-size:13px;font-weight:400;letter-spacing:0;text-transform:none}
      .company-phone-row input{flex:1 1 auto;min-width:0}
      .company-phone-row .fm-select-list-trigger{min-height:0;border-radius:10px;font-size:13px}
      .company-settings .cs-note{margin-top:5px;font-size:10px}
      .company-document-preview{position:sticky;top:12px;min-width:0}
      .company-document-preview-head{display:flex;align-items:center;gap:10px;margin-bottom:7px;color:#667085;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.04em}
      .company-document-preview-head span{display:flex;align-items:center;gap:6px}
      .company-document-preview .cs-previewWrap{padding:0;border-style:solid;background:#fff;overflow:hidden}
      .company-document-preview .cs-page{max-height:none;border-radius:15px;box-shadow:none}
      .company-brand-row .company-settings-card-head span{max-width:220px}
      #csStatus:empty{display:none}
      @media(max-width:1100px){.company-settings-grid{grid-template-columns:1fr}.company-document-preview{position:static}}
      @media(max-width:700px){.company-brand-row{grid-template-columns:1fr}}
      @media(max-width:620px){.company-settings-head{align-items:stretch;flex-direction:column}.company-settings-head .cs-actions{display:grid;grid-template-columns:1fr auto}.company-info-grid{grid-template-columns:1fr}.company-info-grid .address{grid-template-columns:1fr}.company-info-grid .address>*{grid-column:auto!important}}
      @media(max-width:820px){
        .company-settings .company-info-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
        .company-contact-name{grid-column:1;grid-row:1}
        .company-contact-phone{grid-column:2;grid-row:1}
        .company-contact-email{grid-column:1 / -1;grid-row:2}
      }
      /* FM-576: on a phone the calling code and the number need the full width. */
      @media(max-width:520px){.company-settings .company-info-grid>.company-contact-name,.company-settings .company-info-grid>.company-contact-phone,.company-settings .company-info-grid>.company-contact-email{grid-column:1 / -1;grid-row:auto}}
      /* Reports: compact settings on the left, the sample report on the right. */
      .rp-wrap{ max-width:1120px; margin:0 auto; }
      .rp-layout{ display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:16px; align-items:start; }
      .rp-card{ border:1px solid rgba(0,0,0,0.10); border-radius:12px; padding:12px 14px; background:#fff; min-width:0; }
      .rp-head{ display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .rp-head .cs-actions{ margin:0; gap:6px; }
      .rp-head .cs-btn{ padding:6px 11px; font-size:12px; }
      .rp-h{ display:flex; align-items:center; gap:6px; font-weight:1000; font-size:15px; margin:0; }
      .rp-sections{ margin-top:6px; display:grid; gap:0; }
      .rp-section{ padding:10px 0; border-top:1px solid rgba(0,0,0,0.07); }
      .rp-section:first-child{ border-top:0; }
      .rp-section:last-child{ padding-bottom:0; }
      .rp-sectionHead{ margin-bottom:7px; }
      .rp-sectionTitle{ display:flex; align-items:center; gap:6px; font-size:11px; font-weight:1000; color:#667085; letter-spacing:.05em; text-transform:uppercase; line-height:1.2; }
      .rp-sectionTitle .fm-ui-help,.rp-h .fm-ui-help{ text-transform:none; letter-spacing:0; }
      .rp-tgrid{ display:grid; grid-template-columns:repeat(auto-fill,minmax(160px,1fr)); gap:6px; }
      .rp-toggle{ width:100%; min-height:32px; border-radius:8px; border:1px solid rgba(0,0,0,0.11); background:#fff; padding:6px 9px; cursor:pointer; display:flex; align-items:center; gap:8px; transition:border-color .16s ease, background .16s ease; user-select:none; font:inherit; }
      .rp-toggle:hover{ border-color:rgba(var(--primary-rgb,217,48,37),0.35); }
      .rp-toggle .rp-dot{ width:8px; height:8px; border-radius:999px; background:rgba(0,0,0,0.18); flex:0 0 auto; }
      .rp-toggle .rp-label{ text-align:left; font-size:12px; font-weight:850; color:#344054; flex:1 1 auto; min-width:0; line-height:1.25; }
      .rp-toggle .rp-state{ font-size:10px; font-weight:1000; color:#98a2b3; text-transform:uppercase; flex:0 0 auto; }
      .rp-toggle.on{ border-color:rgba(var(--primary-rgb,217,48,37),0.45); background:rgba(var(--primary-rgb,217,48,37),0.04); }
      .rp-toggle.on .rp-dot{ background:var(--primary,#d93025); }
      .rp-toggle.on .rp-state{ color:var(--primary-readable, var(--primary,#d93025)); }
      .rp-toggle.off .rp-label{ color:#667085; }
      .rp-choice{ grid-column:1 / -1; min-height:32px; border-radius:8px; border:1px solid rgba(0,0,0,0.11); background:#fff; padding:3px 3px 3px 9px; display:flex; align-items:center; gap:8px; }
      .rp-choice .rp-label{ font-size:12px; font-weight:850; color:#344054; flex:1 1 auto; min-width:0; line-height:1.25; }
      .rp-seg{ display:inline-flex; gap:2px; padding:2px; border-radius:7px; background:#f2f4f7; flex:0 0 auto; }
      .rp-seg-btn{ appearance:none; border:0; border-radius:5px; background:transparent; padding:4px 10px; font:inherit; font-size:11px; font-weight:850; color:#667085; cursor:pointer; }
      .rp-seg-btn.on{ background:#fff; color:var(--primary-readable,var(--primary,#d93025)); box-shadow:0 1px 2px rgba(15,23,42,.14); }
      .rp-group{ border-top:1px solid rgba(0,0,0,0.07); padding:14px 0 4px; }
      .rp-group + .rp-section{ border-top:0; }
      .rp-groupTitle{ font-size:13px; font-weight:900; color:#101828; }
      .rp-groupNote{ margin:3px 0 0; font-size:12px; color:#667085; line-height:1.4; }
      .rp-preview{ position:sticky; top:0; height:calc(100vh - 150px); min-height:560px; min-width:0; }
      .rp-toggle[data-key="page_gutters"]{ grid-column:1 / -1; max-width:360px; }
      .rp-head .cs-actions{ flex-direction:row; flex-wrap:nowrap; }
      #csPaneReports{ container-type:inline-size; container-name:report-settings; }
      @container report-settings (max-width:760px){ .rp-layout{ grid-template-columns:minmax(0,1fr); } .rp-preview{ position:static; height:720px; } }
      .app-flags-grid{
        column-count:2;
        column-gap:14px;
      }
      .app-flag-group{
        min-width:0;
        display:inline-flex;
        width:100%;
        box-sizing:border-box;
        break-inside:avoid;
        page-break-inside:avoid;
        margin:0 0 14px;
      }
      .app-flag-list{
        display:grid;
        gap:10px;
      }
      /* Billing */
      
      .bl-wrap{ max-width: 980px; margin:0 auto; }
      .bl-card{
        border:1px solid rgba(0,0,0,0.10);
        border-radius:18px;
        padding:14px;
        background:#fff;
        box-shadow:0 14px 34px rgba(0,0,0,0.05);
      }
      .bl-h{ font-weight:1000; font-size:16px; margin:0; }
      .bl-sub{ font-size:12px; font-weight:850; color:#666; margin-top:6px; line-height:1.35; }
      .bl-summary{ font-size:12px; font-weight:500; color:rgba(0,0,0,0.42); margin-top:12px; line-height:1.45; }
      .bl-divider{ height:1px; background:rgba(0,0,0,0.08); margin:14px 0; }
      .bl-row{ display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-top:12px; }
      .bl-left{ display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .bl-pill{
        display:inline-flex; align-items:center; gap:8px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:8px 10px;
        font-weight:950; font-size:12px;
        background:#fff;
        color:#444;
      }
      .bl-ctrl{ display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .bl-stepBtn{
        border:1px solid rgba(0,0,0,0.14);
        background:#fff;
        border-radius:12px;
        padding:10px 12px;
        cursor:pointer;
        font-weight:1000;
        transition:.14s ease;
      }
      .bl-stepBtn:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .bl-stepBtn:disabled{ opacity:.45; cursor:not-allowed; }
      .bl-money{
        width: 100px;
        padding-left: 20px;
        position: relative;
      }
      .bl-moneyWrap{ position:relative; display:inline-flex; align-items:center; gap:6px; min-width:0; }
      .bl-moneyWrap .bl-money{padding:10px;min-width:64px}
      .bl-moneyWrap .usd{
        position:static; flex:0 0 auto;
        font-weight:1000; color:#666; font-size:13px;
        pointer-events:none;
      }
      .bl-toggleLine{
        display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;
        padding:12px; border:1px solid rgba(0,0,0,0.10); border-radius:16px;
        background: rgba(0,0,0,0.01);
        margin-top: 12px;
      }
      .bl-switch{
        border:1px solid rgba(0,0,0,0.12);
        background:#fff;
        border-radius:999px;
        padding:10px 12px;
        font-weight:1000;
        cursor:pointer;
        display:inline-flex;
        align-items:center;
        gap:10px;
        user-select:none;
        transition:.14s ease;
      }
      .bl-switch .dot{
        width:10px; height:10px; border-radius:999px; background: rgba(0,0,0,0.18);
      }
      .bl-switch.on{
        border-color: rgba(var(--primary-rgb,217,48,37),0.45);
        box-shadow: 0 12px 26px rgba(var(--primary-rgb,217,48,37),0.14);
        color:var(--primary-readable, var(--primary,#d93025));
      }
      .bl-switch.on .dot{ background: var(--primary,#d93025); }
      .bl-disabled{
        opacity:.55;
        filter: grayscale(0.2);
        pointer-events:none;
      }
      /* Billing split layout */
      .bl-grid{
        display:grid;
        grid-template-columns: 1.05fr 0.95fr;
        gap: 14px;
      }
      @media (max-width: 980px){
        .bl-grid{ grid-template-columns: 1fr; }
      }
      /* Billing History - chronological ledger */
      .bh-card{
        border:1px solid rgba(0,0,0,0.10);
        border-radius:18px;
        padding:14px;
        background:#fff;
        box-shadow:0 14px 34px rgba(0,0,0,0.05);
        overflow:hidden;
      }
      .bh-top{
        display:flex;
        align-items:flex-start;
        justify-content:space-between;
        gap:10px;
      }
      .bh-h{ font-weight:1000; font-size:16px; margin:0; }
      .bh-sub{ font-size:12px; font-weight:850; color:#666; margin-top:6px; line-height:1.35; }
      .bh-btn{ padding:10px 12px; }
      .bh-list{
        margin-top:12px;
        border:1px solid rgba(0,0,0,0.08);
        border-radius:14px;
        background: rgba(0,0,0,0.01);
        max-height: 560px;
        overflow:auto;
      }
      /* header row (sticky) */
      .bh-head{
        position: sticky;
        top: 0;
        z-index: 2;
        display:grid;
        grid-template-columns: 86px 1fr minmax(0, max-content) minmax(0, max-content);
        gap:10px;
        padding:10px 12px;
        background:#fff;
        border-bottom:1px solid rgba(0,0,0,0.08);
        font-size:11px;
        font-weight:950;
        color:#777;
        letter-spacing:.5px;
        text-transform:uppercase;
      }
      /* each entry */
      .bh-row{
        display:grid;
        grid-template-columns: 86px 1fr minmax(0, max-content) minmax(0, max-content);
        gap:10px;
        padding:12px 12px;
        border-top:1px solid rgba(0,0,0,0.06);
        background:#fff;
        align-items:start;
      }
      .bh-row:first-child{ border-top:0; }
      .bh-delta, .bh-balance{
        justify-self:end;
        text-align:right;
        font-size:12px;
        font-weight:1000;
        color:#222;
        white-space:nowrap;
        font-variant-numeric: tabular-nums;
      }
      .bh-left{ }
      .bh-date{
        font-size:12px;
        font-weight:1000;
        color:#444;
        line-height:1.05;
      }
      .bh-time{
        margin-top:6px;
        font-size:11px;
        font-weight:900;
        color:#888;
        line-height:1.05;
        white-space:nowrap;
      }
      .bh-mid{ min-width:0; }
      .bh-title{
        font-weight:1000;
        font-size:13px;
        color:#111;
        line-height:1.2;
      }
      .bh-subline{
        margin-top:6px;
        font-size:12px;
        font-weight:850;
        color:#666;
        line-height:1.25;
        word-break:break-word;
      }
      .bh-delta.neg{ color:#111; opacity:.9; }
      .bh-delta.pos{ var(--primary-readable, var(--primary,#d93025)); }
      .bh-balance{ color:#444; font-weight:950; }
      .bh-empty{
        padding:14px 12px;
        font-size:12px;
        font-weight:850;
        color:#777;
      }
      
      .bh-pill{
        display:inline-flex;
        align-items:center;
        gap:8px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:6px 9px;
        font-weight:950;
        font-size:12px;
        background:#fff;
        color:#444;
        white-space:nowrap;
      }
      .bh-pill.good{
        border-color: rgba(var(--primary-rgb,217,48,37),0.35);
        background: rgba(var(--primary-rgb,217,48,37),0.06);
        color:var(--primary-readable, var(--primary,#d93025));
      }
      .bh-pill.bad{
        border-color: rgba(0,0,0,0.18);
        background: rgba(0,0,0,0.04);
        color:#333;
      }
      .bh-pill.muted{
        opacity:.75;
      }
      /* Monthly Statement */
      .ms-card{
        border:1px solid rgba(0,0,0,0.10);
        border-radius:18px;
        padding:14px;
        background:#fff;
        box-shadow:0 14px 34px rgba(0,0,0,0.05);
        margin-top:14px;
      }
      .ms-top{
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:12px;
        flex-wrap:wrap;
      }
      .ms-h{ font-weight:1000; font-size:16px; margin:0; }
      .ms-sub{ font-size:12px; font-weight:850; color:#666; margin-top:6px; line-height:1.35; }
      .ms-nav{
        display:flex;
        align-items:center;
        gap:8px;
      }
      .ms-navBtn{
        border:1px solid rgba(0,0,0,0.14);
        background:#fff;
        border-radius:12px;
        padding:9px 11px;
        cursor:pointer;
        font-weight:1000;
        transition:.14s ease;
        display:inline-flex;
        align-items:center;
      }
      .ms-navBtn:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .ms-navBtn:disabled{ opacity:.4; cursor:not-allowed; }
      .ms-monthLabel{
        font-weight:1000;
        font-size:14px;
        min-width:140px;
        text-align:center;
      }
      .ms-summary{
        display:flex;
        gap:10px;
        flex-wrap:wrap;
        margin-top:14px;
      }
      .ms-stat{
        border:1px solid rgba(0,0,0,0.10);
        border-radius:14px;
        padding:14px 16px;
        background:rgba(0,0,0,0.01);
        flex:1 1 140px;
        min-width:140px;
      }
      .ms-statLabel{
        font-size:11px;
        font-weight:950;
        color:#777;
        letter-spacing:.5px;
        text-transform:uppercase;
      }
      .ms-statVal{
        font-size:22px;
        font-weight:1000;
        color:#111;
        margin-top:6px;
        font-variant-numeric: tabular-nums;
      }
      .ms-actions{
        display:flex;
        gap:10px;
        flex-wrap:wrap;
        margin-top:14px;
      }
      .ms-loading{
        padding:14px 0;
        font-size:13px;
        font-weight:850;
        color:#777;
      }
      /* Statement modal */
      .ms-modalBack{
        position:fixed; inset:0;
        background:rgba(0,0,0,0.42);
        display:flex; align-items:center; justify-content:center;
        z-index:2147483300; padding:14px;
      }
      .ms-modal{
        width:min(780px, 100%);
        max-height: calc(100vh - 40px);
        background:#fff;
        border-radius:18px;
        border:1px solid rgba(0,0,0,0.10);
        box-shadow: 0 22px 70px rgba(0,0,0,0.22);
        overflow:hidden;
        display:flex;
        flex-direction:column;
      }
      .ms-mHeader{
        padding:16px 16px;
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:10px;
        border-bottom:1px solid rgba(0,0,0,0.08);
        flex:0 0 auto;
      }
      .ms-mTitle{ font-weight:1000; font-size:16px; }
      .ms-mClose{
        border:1px solid rgba(0,0,0,0.14);
        background:#fff;
        border-radius:12px;
        padding:8px 10px;
        cursor:pointer;
        font-weight:1000;
      }
      .ms-mClose:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .ms-mBody{
        flex:1 1 auto;
        overflow:auto;
        padding:0;
      }
      .ms-mFooter{
        padding:14px 16px;
        border-top:1px solid rgba(0,0,0,0.08);
        display:flex;
        gap:10px;
        justify-content:space-between;
        align-items:center;
        flex-wrap:wrap;
        flex:0 0 auto;
      }
      .ms-mFooterLeft{
        font-size:13px;
        font-weight:1000;
        color:#333;
      }
      .ms-table{
        width:100%;
        border-collapse:collapse;
        font-size:13px;
      }
      .ms-table th{
        position:sticky;
        top:0;
        z-index:2;
        background:#fff;
        padding:12px 14px;
        text-align:left;
        font-weight:1000;
        font-size:11px;
        color:#777;
        letter-spacing:.5px;
        text-transform:uppercase;
        border-bottom:1px solid rgba(0,0,0,0.08);
      }
      .ms-table th.right{ text-align:right; }
      .ms-table td{
        padding:12px 14px;
        border-top:1px solid rgba(0,0,0,0.05);
        vertical-align:top;
      }
      .ms-table tr:first-child td{ border-top:0; }
      .ms-table td.right{
        text-align:right;
        font-weight:1000;
        font-variant-numeric:tabular-nums;
      }
      .ms-table .ms-addr{
        font-weight:1000;
        color:#111;
        line-height:1.2;
      }
      .ms-table .ms-issuer{
        font-size:12px;
        font-weight:800;
        color:#666;
        margin-top:4px;
      }
      .ms-table .ms-typePill{
        display:inline-flex;
        align-items:center;
        gap:6px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:5px 9px;
        font-weight:950;
        font-size:11px;
        background:#fff;
        color:#444;
        text-transform:capitalize;
      }
      .ms-table .ms-statusPill{
        display:inline-flex;
        align-items:center;
        gap:6px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:5px 9px;
        font-weight:950;
        font-size:11px;
        background:#fff;
        color:#444;
      }
      .ms-table .ms-statusPill.completed{
        border-color: rgba(var(--primary-rgb,217,48,37),0.35);
        color:var(--primary-readable, var(--primary,#d93025));
      }
      .ms-table .ms-statusPill.rejected{
        opacity:.6;
      }
      .ms-table .ms-cost{
        font-weight:1000;
        font-variant-numeric: tabular-nums;
      }
      .ms-table .ms-cost.zero{ opacity:.45; }
      .ms-mEmpty{
        padding:40px 14px;
        text-align:center;
        font-size:13px;
        font-weight:850;
        color:#777;
      }
      /* Users */
      .cu-top{ display:flex; align-items:flex-end; justify-content:space-between; gap:12px; margin-bottom:12px; flex-wrap:wrap; }
      .cu-title{ font-weight:1000; font-size:16px; }
      .cu-actions{ display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
      .cu-btn{
        border:1px solid rgba(0,0,0,0.14);
        background:#fff;
        border-radius:999px;
        padding:10px 12px;
        font-weight:1000;
        cursor:pointer;
        transition:.14s ease;
        display:inline-flex; align-items:center; gap:8px;
        user-select:none;
      }
      .cu-btn:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .cu-btn.toggle.on{
        border-color: rgba(var(--primary-rgb,217,48,37),0.45);
        color:var(--primary-readable, var(--primary,#d93025));
        box-shadow:0 12px 26px rgba(var(--primary-rgb,217,48,37),0.12);
      }
      .cu-table{ width:100%; border-collapse:separate; border-spacing:0; overflow:hidden; border-radius:16px; border:1px solid rgba(0,0,0,0.10); }
      .cu-th, .cu-td{ padding:12px 12px; font-size:13px; vertical-align:top; }
      .cu-th{ background:rgba(0,0,0,0.02); font-weight:1000; color:#444; border-bottom:1px solid rgba(0,0,0,0.08); }
      .cu-trMain .cu-td{ border-top:1px solid rgba(0,0,0,0.06); }
      .cu-trMain:first-child .cu-td{ border-top:0; }
      .cu-trMain.me .cu-td{
        background:linear-gradient(180deg, rgba(var(--primary-rgb,217,48,37),0.08), rgba(var(--primary-rgb,217,48,37),0.03));
      }
      .cu-trMain.me .cu-td:first-child{
        box-shadow: inset 4px 0 0 var(--primary-readable, var(--primary,#d93025));
      }
      .cu-trPerm.me .cu-permShell{
        background:rgba(var(--primary-rgb,217,48,37),0.035);
      }
      .cu-userCell{ display:flex; align-items:center; gap:8px; width:100%; min-width:0; }
      .cu-userAvatar{
        position:relative;
        width:40px; height:40px;
        border-radius:12px;
        border:1px solid rgba(0,0,0,0.08);
        background:rgba(0,0,0,0.06);
        display:flex; align-items:center; justify-content:center;
        overflow:hidden;
        flex:0 0 auto;
        padding:0;
        color:rgba(0,0,0,0.45);
        font-size:16px;
        font-weight:800;
      }
      button.cu-userAvatar{
        cursor:pointer;
        transition:.15s ease;
      }
      button.cu-userAvatar:hover{
        border-color:rgba(0,0,0,0.16);
        background:rgba(0,0,0,0.08);
      }
      .cu-userAvatar img{
        width:100%; height:100%;
        object-fit:cover;
        display:block;
      }
      .cu-userAvatarEdit{
        position:absolute;
        right:2px; bottom:2px;
        width:16px; height:16px;
        border-radius:999px;
        background:#fff;
        border:1px solid rgba(0,0,0,0.12);
        display:flex; align-items:center; justify-content:center;
        font-size:8px;
        color:#555;
      }
      .cu-userAvatarStatic .cu-userAvatarEdit{ display:none; }
      .cu-fileInput{ display:none !important; }
      .cu-userText{ flex:0 1 auto; min-width:0; }
      .cu-userName{ font-weight:1000; line-height:1.15; }
      button.cu-userName{border:0;background:transparent;padding:0;color:#101828;font:inherit;font-weight:1000;line-height:1.15;text-align:left;cursor:pointer}
      button.cu-userName:hover{color:var(--primary-readable,var(--primary,#d93025));text-decoration:underline}
      .cu-userEmail{ margin-top:4px; font-size:12px; font-weight:800; color:#666; line-height:1.15; }
      .cu-userCell .cu-tag.you{ flex:0 0 auto; white-space:nowrap; }
      .cu-centerCell{ text-align:center; }
      .cu-centerCell .cu-pill{ margin: 0 auto; }
      .cu-th.userHead{ text-align:left; }
      .cu-tag{
        display:inline-flex; align-items:center; gap:8px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:6px 9px;
        font-weight:950; font-size:12px;
        background:#fff;
        color:#444;
      }
      .cu-tag.you{
        border-color: rgba(var(--primary-rgb,217,48,37),0.30);
        background: rgba(var(--primary-rgb,217,48,37),0.12);
        color: var(--primary-readable, var(--primary,#d93025));
        box-shadow: 0 8px 18px rgba(var(--primary-rgb,217,48,37),0.12);
      }
      .cu-pill{
        display:inline-flex; align-items:center; gap:8px;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:999px;
        padding:7px 10px;
        font-weight:950; font-size:12px;
        background:#fff;
        color:#444;
      }
      .cu-pill.active{ }
      .cu-pill.never{ border-color: rgba(var(--primary-rgb,217,48,37),0.35); var(--primary-readable, var(--primary,#d93025)); background: rgba(var(--primary-rgb,217,48,37),0.06); }
      .cu-pill.off{ opacity:.60; }
      .cu-pill.level{ border-color: rgba(0,0,0,0.14); background: rgba(0,0,0,0.02); }
      .cu-actionsCell{ width: 52px; padding-right: 10px; text-align:right; }
      .cu-kebab{
        border:1px solid rgba(0,0,0,0.14);
        background:#fff;
        border-radius:12px;
        padding:8px 10px;
        cursor:pointer;
        font-weight:1000;
        transition:.14s ease;
      }
      .cu-kebab:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .cu-fmenu{
        position:fixed;
        min-width: 200px;
        background:#fff;
        border:1px solid rgba(0,0,0,0.10);
        border-radius:14px;
        box-shadow: 0 18px 55px rgba(0,0,0,0.18);
        overflow:hidden;
        z-index: 99999;
        display:none;
      }
      .cu-fmenu.open{ display:block; }
      .cu-mi{
        width:100%;
        text-align:left;
        border:0;
        background:#fff;
        padding:12px 12px;
        font-weight:1000;
        cursor:pointer;
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:10px;
      }
      .cu-mi:hover{ background: rgba(0,0,0,0.03); }
      .cu-mi.disabled{ opacity:.45; cursor:not-allowed; }
      .cu-mi.disabled:hover{ background:#fff; }
      .cu-trPerm td{ padding:0; border-top:0; }
      .cu-permShell{ border-top:1px solid rgba(0,0,0,0.06); background: rgba(0,0,0,0.015); }
      .cu-permWrap{
        overflow:hidden;
        max-height:0;
        opacity:0;
        transform:translateY(-4px);
        transition:max-height .18s ease, opacity .18s ease, transform .18s ease;
      }
      .cu-permWrap.open{
        max-height:340px;
        opacity:1;
        transform:none;
      }
      .cu-permInner{ padding: 10px 12px 12px; display:flex; flex-direction:column; gap:8px; }
      .cu-permTop{ display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .cu-rolePresets{
        display:flex;
        flex-wrap:wrap;
        gap:6px;
        flex:1 1 auto;
      }
      .cu-roleBtn{
        border:1px solid rgba(0,0,0,0.10);
        background:#fff;
        border-radius:10px;
        padding:6px 10px;
        font-weight:800;
        font-size:11px;
        color:rgba(0,0,0,0.45);
        cursor:pointer;
        display:inline-flex;
        align-items:center;
        gap:6px;
        line-height:1.2;
        transition:.15s ease;
      }
      .cu-roleBtn:hover{
        border-color:rgba(0,0,0,0.20);
        color:rgba(0,0,0,0.65);
      }
      .cu-roleBtn.active{
        border-color:var(--primary-readable, var(--primary,#d93025));
        background:rgba(var(--primary-readable-rgb, var(--primary-rgb,217,48,37)),0.08);
        color:var(--primary-readable, var(--primary,#d93025));
      }
      .cu-roleBtn.custom{
        border-style:dashed;
      }
      .cu-roleBtn:disabled{
        opacity:.55;
        cursor:not-allowed;
      }
      .cu-roleBtn:disabled:hover{
        border-color:rgba(0,0,0,0.10);
        color:rgba(0,0,0,0.45);
      }
      .cu-permHint{
        flex:1 1 220px;
        margin-left:auto;
        font-size:11px;
        font-weight:700;
        color:rgba(0,0,0,0.45);
        text-align:right;
      }
      .cu-permHint:empty{ display:none; }
      .cu-permGrid{
        display:flex;
        flex-wrap:wrap;
        gap:6px;
        padding-top:10px;
        border-top:1px dashed rgba(0,0,0,0.08);
      }
      .cu-permLabel{
        width:100%;
        font-size:10px;
        font-weight:700;
        letter-spacing:.5px;
        text-transform:uppercase;
        color:rgba(0,0,0,0.25);
        margin-bottom:2px;
      }
      .cu-pbtn{
        border:1px solid rgba(0,0,0,0.06);
        background:rgba(0,0,0,0.02);
        border-radius:8px;
        padding:5px 10px;
        font-weight:700;
        font-size:10px;
        cursor:pointer;
        transition:.15s ease;
        user-select:none;
        display:inline-flex;
        align-items:center;
        gap:5px;
        color:rgba(0,0,0,0.35);
        line-height:1.2;
      }
      .cu-pbtn:hover{
        border-color:rgba(0,0,0,0.15);
        color:rgba(0,0,0,0.5);
        background:rgba(0,0,0,0.03);
      }
      .cu-pbtn.on{
        border-color:var(--primary-readable, var(--primary,#d93025));
        background:rgba(var(--primary-readable-rgb, var(--primary-rgb,217,48,37)),0.08);
        color:var(--primary-readable, var(--primary,#d93025));
      }
      .cu-pbtn.on .dot{ background: var(--primary-readable, var(--primary,#d93025)); }
      .cu-pbtn .dot{
        width:7px; height:7px; border-radius:999px;
        background: rgba(0,0,0,0.12);
      }
      .cu-pbtn.ro{ cursor:not-allowed; opacity:0.8; }
      .cu-pbtn.ro:hover{
        border-color: rgba(0,0,0,0.06);
        color:rgba(0,0,0,0.35);
        background:rgba(0,0,0,0.02);
      }
      .cu-modalBack{ position:fixed; inset:0; background:rgba(0,0,0,0.42); display:flex; align-items:center; justify-content:center; z-index:2147483300; padding:14px; }
      .cu-modal{ width:min(560px, 100%); max-height:calc(100% - 28px); background:#fff; border-radius:18px; border:1px solid rgba(0,0,0,0.10); box-shadow:0 22px 70px rgba(0,0,0,0.22); overflow:hidden; display:flex; flex-direction:column; }
      .cu-mh{ flex:0 0 auto; padding:14px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; border-bottom:1px solid rgba(0,0,0,0.08); }
      .cu-mt{ font-weight:1000; font-size:15px; }
      .cu-mx{ border:1px solid rgba(0,0,0,0.14); background:#fff; border-radius:12px; padding:8px 10px; cursor:pointer; font-weight:1000; }
      .cu-mx:hover{ border-color:var(--primary-readable, var(--primary,#d93025)); color:var(--primary-readable, var(--primary,#d93025)); }
      .cu-mb{ min-height:0; flex:1 1 auto; overflow-y:auto; overscroll-behavior:contain; padding:14px; }
      .cu-msub{ font-size:12px; font-weight:850; color:#666; margin-top:4px; }
      .cu-rows{ display:grid; gap:10px; margin-top:12px; }
      .cu-row{ display:flex; flex-direction:column; gap:6px; }
      .cu-lbl{ font-size:11px; font-weight:950; color:#777; letter-spacing:.5px; text-transform:uppercase; }
      .cu-mactions{ flex:0 0 auto; padding:14px; border-top:1px solid rgba(0,0,0,0.08); display:flex; gap:10px; justify-content:flex-end; flex-wrap:wrap; }
      .cu-newAvatarRow{
        display:flex;
        justify-content:center;
        margin-bottom:2px;
      }
      .cu-newAvatarWrap{
        display:flex;
        flex-direction:column;
        align-items:center;
        gap:8px;
      }
      .cu-newAvatarNote{
        font-size:11px;
        font-weight:700;
        color:rgba(0,0,0,0.42);
        text-align:center;
      }

      /* ==========================================================
         MOBILE RESPONSIVE - max-width: 820px
         All mobile overrides below. Desktop is completely unaffected.
         ========================================================== */
      @media (max-width: 820px){

        /* --- Company grid: always single column on mobile --- */
        .cs-grid{
          grid-template-columns:1fr !important;
        }

        /* --- Preview section: smaller on mobile --- */
        .cs-previewWrap{ padding:8px; }
        .cs-page{ max-height:320px; }

        /* --- Color line: wrap nicely --- */
        .cs-colorline{ flex-wrap:wrap; gap:8px; }

        /* --- Actions: full-width buttons --- */
        .cs-actions{
          flex-direction:column;
          gap:8px;
        }
        .cs-actions .cs-btn{
          width:100%;
          justify-content:center;
        }

        /* --- Inputs: larger touch targets --- */
        .cs-in{
          padding:14px 12px;
          font-size:16px; /* prevents iOS zoom */
          border-radius:12px;
        }

        /* **** USERS TABLE: card layout on mobile **** */
        .cu-top{
          flex-direction:column;
          align-items:stretch;
          gap:10px;
        }
        .cu-actions{
          justify-content:flex-start;
        }
        .cu-table{
          border-radius:14px;
        }
        .cu-th{
          display:none;
        }
        thead{
          display:none;
        }
        .cu-trMain{
          display:flex !important;
          flex-wrap:wrap;
          align-items:center;
          gap:6px 8px;
          padding:12px 44px 12px 12px;
          border-top:1px solid rgba(0,0,0,0.06);
          position:relative;
        }
        .cu-trMain:first-child{border-top:0}
        .cu-trMain .cu-td{
          padding:0;
          border-top:0 !important;
          display:flex;
          align-items:center;
          gap:8px;
        }
        /* User info cell: full width row */
        .cu-trMain .cu-td:first-child{
          flex:1 1 100%;
          min-width:0;
        }
        /* Level pill & status pill: inline, side by side */
        .cu-centerCell{
          flex:0 0 auto;
          text-align:left;
        }
        .cu-centerCell .cu-pill{
          margin:0;
          font-size:11px;
          padding:4px 8px;
        }
        /* Kebab: pinned top-right of card */
        .cu-actionsCell{
          position:absolute !important;
          top:12px;
          right:8px;
          width:auto;
          padding:0;
        }
        .cu-trPerm{
          display:block !important;
        }
        .cu-trPerm td{
          display:block !important;
        }
        .cu-permWrap.open{
          max-height:520px;
        }
        .cu-permInner{
          padding:10px 8px 12px;
        }
        .cu-permTop{
          flex-direction:column;
          align-items:stretch;
          gap:8px;
        }
        .cu-rolePresets{
          width:100%;
        }
        .cu-roleBtn{
          justify-content:center;
          flex:1 1 calc(50% - 6px);
        }
        .cu-roleBtn.custom{
          flex-basis:100%;
        }
        .cu-permHint{
          margin-left:0;
          text-align:left;
        }
        .cu-permGrid{
          gap:6px;
        }
        .cu-pbtn{
          font-size:11px;
          padding:8px 8px;
        }

        /* --- Floating menu: bottom sheet style on mobile --- */
        .cu-fmenu{
          left:8px !important;
          right:8px !important;
          bottom:8px !important;
          top:auto !important;
          width:auto !important;
          min-width:0;
          border-radius:16px;
        }
        .cu-mi{
          padding:14px 14px;
          font-size:14px;
        }

        /* --- User modals: near full-screen --- */
        .cu-modalBack{
          padding:8px;
          align-items:flex-end;
        }
        .cu-modal{
          width:100%;
          max-height:calc(100% - 16px);
          border-radius:16px 16px 0 0;
        }
        .cu-mb{
          padding:12px;
        }
        .cu-mb .cs-in{
          font-size:16px;
        }
        .cu-mactions{
          padding:12px;
          flex-direction:column;
        }
        .cu-mactions .cs-btn{
          width:100%;
          justify-content:center;
        }

        /* **** REPORTS **** */
        .rp-wrap{ padding:0; }
        .rp-card{ padding:10px; }
        .app-flags-grid{
          column-count:1;
          column-gap:0;
        }

        /* **** BILLING **** */
        .bl-wrap{ padding:0; }
        .bl-grid{
          grid-template-columns:1fr !important;
        }
        .bl-card{ padding:12px; border-radius:14px; }
        .bl-h{ font-size:15px; }

        /* --- Billing rows: stack vertically --- */
        .bl-row{
          flex-direction:column;
          align-items:stretch;
          gap:8px;
        }
        .bl-left{
          justify-content:space-between;
        }
        .bl-ctrl{
          justify-content:center;
        }
        .bl-toggleLine{
          flex-direction:column;
          align-items:stretch;
          gap:8px;
          padding:10px;
        }
        .bl-money{
          width:80px;
        }
        .bl-stepBtn{
          padding:12px 14px;
        }

        /* --- Billing history --- */
        .bh-card{ padding:12px; border-radius:14px; }
        .bh-top{
          flex-direction:column;
          gap:8px;
        }
        .bh-list{
          max-height:400px;
          border-radius:12px;
        }
        .bh-head{
          grid-template-columns:60px 1fr max-content !important;
          gap:6px;
          padding:8px 10px;
          font-size:10px;
        }
        .bh-row{
          grid-template-columns:60px 1fr max-content !important;
          gap:6px;
          padding:10px 10px;
        }
        .bh-date{ font-size:11px; }
        .bh-time{ font-size:10px; margin-top:3px; }
        .bh-title{ font-size:12px; }
        .bh-subline{ font-size:11px; margin-top:3px; }
        .bh-delta{ font-size:11px; }

        /* --- Monthly Statement --- */
        .ms-card{ padding:12px; border-radius:14px; }
        .ms-top{
          flex-direction:column;
          align-items:stretch;
          gap:8px;
        }
        .ms-nav{
          justify-content:center;
        }
        .ms-monthLabel{
          min-width:110px;
          font-size:13px;
        }
        .ms-summary{
          flex-direction:column;
          gap:8px;
        }
        .ms-stat{
          min-width:0;
          padding:12px;
          border-radius:12px;
        }
        .ms-statVal{ font-size:18px; }
        .ms-actions{
          flex-direction:column;
        }
        .ms-actions .cs-btn{
          width:100%;
          justify-content:center;
        }

        /* --- Statement modal: full-screen on mobile --- */
        .ms-modalBack{
          padding:0;
          align-items:flex-end;
        }
        .ms-modal{
          width:100vw;
          max-height:100vh;
          border-radius:16px 16px 0 0;
        }
        .ms-mHeader{
          padding:12px 14px;
        }
        .ms-mTitle{ font-size:14px; }
        .ms-mBody{
          -webkit-overflow-scrolling:touch;
        }
        /* Statement table: responsive card rows */
        .ms-table th{
          padding:10px 10px;
          font-size:10px;
        }
        .ms-table td{
          padding:10px 10px;
          font-size:12px;
        }
        /* Hide # and Type columns on small screens */
        .ms-table th:nth-child(1),
        .ms-table td:nth-child(1),
        .ms-table th:nth-child(4),
        .ms-table td:nth-child(4){
          display:none;
        }
        .ms-mFooter{
          padding:10px 14px;
          flex-direction:column;
          gap:8px;
        }
        .ms-mFooter > div{
          width:100%;
        }
        .ms-mFooter > div:last-child{
          display:flex;
          flex-direction:column;
          gap:8px;
        }
        .ms-mFooter .cs-btn{
          width:100%;
          justify-content:center;
        }

        /* --- Mobile polish pass for Users + Billing --- */
        .cs-card,
        .cs-pane,
        .bl-wrap,
        .bl-card,
        .bh-card,
        .ms-card,
        .cu-table{
          min-width:0;
          max-width:100%;
          box-sizing:border-box;
        }
        .cu-actions{
          display:grid;
          grid-template-columns:repeat(2,minmax(0,1fr));
          gap:7px;
        }
        .cu-actions .cu-btn{
          min-width:0;
          width:100%;
          justify-content:center;
          padding:9px 8px;
          font-size:11px;
          gap:6px;
          white-space:nowrap;
        }
        .cu-actions .cu-btn:nth-child(3){
          grid-column:1/-1;
        }
        .cu-actions .cu-btn:first-child:last-child{
          grid-column:1/-1;
        }
        .cu-table,
        .cu-table tbody,
        .cu-trMain,
        .cu-trPerm{
          display:block;
          width:100%;
        }
        .cu-table{
          border:0;
          border-radius:0;
          overflow:visible;
          background:transparent;
        }
        .cu-trMain{
          margin:0 0 8px;
          border:1px solid rgba(0,0,0,0.08);
          border-radius:14px;
          background:#fff;
          box-shadow:0 8px 18px rgba(15,23,42,.04);
        }
        .cu-trMain.me{
          border-color:rgba(var(--primary-rgb,217,48,37),.18);
          box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.06);
        }
        .cu-userCell{
          align-items:flex-start;
          gap:9px;
        }
        .cu-userAvatar{
          width:34px;
          height:34px;
          border-radius:11px;
          font-size:14px;
        }
        .cu-userText{
          flex:1 1 auto;
          overflow:hidden;
        }
        .cu-userName,
        button.cu-userName,
        .cu-userEmail{
          max-width:100%;
          overflow:hidden;
          text-overflow:ellipsis;
          white-space:nowrap;
        }
        .cu-userName,
        button.cu-userName{
          font-size:13px;
        }
        .cu-userEmail{
          font-size:11px;
          margin-top:3px;
        }
        .cu-userCell .cu-tag.you{
          position:absolute;
          top:11px;
          right:43px;
          padding:4px 7px;
          font-size:10px;
          gap:4px;
        }
        .cu-centerCell{
          max-width:calc(50% - 4px);
        }
        .cu-centerCell .cu-pill{
          max-width:100%;
          overflow:hidden;
          text-overflow:ellipsis;
          white-space:nowrap;
        }
        .cu-kebab{
          width:32px;
          height:32px;
          padding:0;
          display:grid;
          place-items:center;
          border-radius:10px;
        }
        .cu-permShell{
          margin:-8px 0 10px;
          border:1px solid rgba(0,0,0,0.08);
          border-top:0;
          border-radius:0 0 14px 14px;
          background:#fbfcfe;
          overflow:hidden;
        }
        .cu-permWrap.open{
          max-height:none;
        }
        .cu-permInner{
          gap:9px;
        }
        .cu-rolePresets{
          display:grid;
          grid-template-columns:repeat(2,minmax(0,1fr));
          gap:6px;
        }
        .cu-roleBtn,
        .cu-roleBtn.custom{
          min-width:0;
          flex-basis:auto;
          padding:7px 6px;
          font-size:10.5px;
          gap:4px;
        }
        .cu-roleBtn.custom{
          grid-column:1/-1;
        }
        .cu-permGrid{
          display:grid;
          grid-template-columns:repeat(2,minmax(0,1fr));
        }
        .cu-permLabel{
          grid-column:1/-1;
        }
        .cu-pbtn{
          justify-content:flex-start;
          min-width:0;
          overflow:hidden;
        }
        .cu-pbtn span:last-child{
          min-width:0;
          overflow:hidden;
          text-overflow:ellipsis;
          white-space:nowrap;
        }
        .cu-fmenu{
          bottom:calc(8px + var(--referral-mobile-inset,0px)) !important;
          max-height:calc(100dvh - 24px - var(--referral-mobile-inset,0px));
          overflow:auto;
        }
        .cu-modalBack,
        .ms-modalBack{
          bottom:var(--referral-mobile-inset,0px);
        }
        .cu-modal{
          max-height:calc(100dvh - 16px - var(--referral-mobile-inset,0px));
          display:flex;
          flex-direction:column;
        }
        .cu-mb{
          overflow:auto;
          -webkit-overflow-scrolling:touch;
        }
        .bl-card[style*="margin-bottom"]{
          margin-bottom:10px!important;
        }
        .bl-row{
          margin-top:10px;
        }
        .bl-row[style*="align-items:center"]{
          align-items:stretch!important;
        }
        .bl-left{
          width:100%;
          min-width:0;
          align-items:flex-start;
          gap:6px;
        }
        .bl-pill{
          max-width:100%;
          padding:6px 8px;
          font-size:11px;
          gap:6px;
          white-space:normal;
          line-height:1.2;
        }
        .bl-ctrl{
          width:100%;
          display:grid;
          grid-template-columns:38px minmax(0,1fr) 38px;
          gap:6px;
          align-items:center;
        }
        .bl-card > .bl-row:first-child .bl-ctrl{
          grid-template-columns:minmax(0,1fr) auto;
          justify-content:stretch;
        }
        .bl-card > .bl-row:first-child .credits-value{
          font-size:22px!important;
          align-self:center;
        }
        .bl-card > .bl-row:first-child .cs-btn{
          min-height:36px;
          padding:9px 10px;
          white-space:nowrap;
        }
        .bl-toggleLine{
          gap:8px;
          padding:9px;
        }
        .bl-toggleLine .bl-left{
          flex-direction:row;
          align-items:center;
          justify-content:space-between;
        }
        .bl-switch{
          width:100%;
          justify-content:center;
          min-height:36px;
          padding:8px 10px;
        }
        .bl-stepBtn{
          width:38px;
          height:38px;
          padding:0;
          display:grid;
          place-items:center;
        }
        .bl-moneyWrap{
          width:100%;
        }
        .bl-money{
          width:100%;
          min-width:0;
          height:38px;
          text-align:center;
          padding:8px 12px 8px 24px;
        }
        .bl-summary{
          margin-top:10px;
          font-size:11.5px;
        }
        .bl-card .cs-actions{
          display:grid;
          grid-template-columns:1fr 1fr;
          gap:8px;
        }
        .bl-card .cs-actions .cs-btn{
          width:100%;
          justify-content:center;
          min-height:38px;
          padding:9px 10px;
          font-size:12px;
        }
        .bh-card,
        .ms-card{
          margin-top:10px;
        }
        .bh-top .bh-btn{
          width:100%;
          justify-content:center;
          min-height:36px;
          padding:8px 10px;
        }
        .bh-list{
          max-height:none;
          overflow:visible;
          border:0;
          background:transparent;
        }
        .bh-head{
          display:none;
        }
        .bh-row{
          grid-template-columns:minmax(58px,.7fr) minmax(0,1.5fr) minmax(68px,.8fr) !important;
          border:1px solid rgba(0,0,0,0.08);
          border-radius:12px;
          margin-bottom:8px;
          padding:9px;
        }
        .bh-balance{
          display:none;
        }
        .bh-delta{
          align-self:center;
        }
        .ms-nav{
          width:100%;
          display:grid;
          grid-template-columns:36px minmax(0,1fr) 36px;
        }
        .ms-navBtn{
          min-height:36px;
          justify-content:center;
          padding:0;
        }
        .ms-monthLabel{
          min-width:0;
          overflow:hidden;
          text-overflow:ellipsis;
          white-space:nowrap;
        }
        .ms-summary{
          display:grid;
          grid-template-columns:1fr;
        }
        .ms-modal{
          max-height:calc(100dvh - var(--referral-mobile-inset,0px));
        }
        .ms-table,
        .ms-table tbody,
        .ms-table tr,
        .ms-table td{
          display:block;
          width:100%;
          box-sizing:border-box;
        }
        .ms-table thead{
          display:none;
        }
        .ms-table tr{
          width:calc(100% - 20px);
          border:1px solid rgba(0,0,0,0.08);
          border-radius:12px;
          margin:10px;
          overflow:hidden;
          background:#fff;
        }
        .ms-table td,
        .ms-table td.right{
          display:block;
          text-align:left;
          border-top:0;
          padding:8px 10px;
          font-size:11.5px;
        }
      }

      /* Extra small phones */
      @media (max-width: 380px){
        .cu-pbtn{
          font-size:10px;
          padding:6px 6px;
        }
        .bl-money{
          width:70px;
        }
        /* Statement table: hide Date column too on tiny screens */
        .ms-table th:nth-child(3),
        .ms-table td:nth-child(3){
          display:none;
        }
      }
    `);
    // An embedded pane says so, with its sub-page, so a self-mounting category (People) opens there and leaves the page's route alone.
    const embeddedPaneAttrs = (section) => embeddedSettings && section.id === activeTab ? ` data-settings-embedded="1" data-settings-view="${escapeHtml(embeddedRoute.settingsView)}" data-settings-entity="${escapeHtml(embeddedRoute.settingsEntity)}"` : '';
    const sectionPaneHtml = (section) => `<div class="cs-pane ${activeTab === section.id ? 'active' : ''}" id="${section.paneId}" role="tabpanel" data-settings-pane="${section.id}"${embeddedPaneAttrs(section)}></div>`;
    const kitText = window.FirstMateSettingsKit.t;
    // What settings search can do besides opening a page: found by its label or by any of these words, and run by
    // FirstMateSettingsSearch.open (the index generator reads this list).
    const settingsActions = [
      { id:'request', label:globalThis.PlatformLanguage?.text("product-requests","requests_form_title","Send a request") ?? "Send a request", keywords:'feature request, idea, suggestion, feedback, bug, report a problem, problem, issue, question, support, help, contact support' }
    ];
    const requestHtml = embeddedSettings ? '' : `<button class="cs-request" type="button" data-settings-request data-settings-autosave="off" data-settings-search-ignore aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(settingsActions[0].label)}"><span><i class="fas fa-comment-dots" aria-hidden="true"></i><b aria-hidden="true">${escapeHtml(settingsActions[0].label)}</b></span></button>`;
    const headerHtml = `
      <div class="cs-wrap ${String(embeddedSettings ? 'embedded-tab-only' : '')}" data-size="large" data-at="page">
        <div class="cs-layout">
          <aside class="cs-sidebar" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_e22e1a31e49113","Settings categories") ?? "Settings categories")}">
            <header class="cs-heading"><h2 class="cs-title">${escapeHtml(kitText('set_title', 'Settings'))}</h2>${requestHtml}</header>
            <div class="cs-settings-search">
              <i class="fas fa-magnifying-glass" aria-hidden="true"></i>
              <input type="text" inputmode="search" role="combobox" aria-autocomplete="list" aria-expanded="false" data-settings-search data-settings-autosave="off" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_6232d2f546ad35","Search settings") ?? "Search settings")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_6232d2f546ad35","Search settings") ?? "Search settings")}" autocomplete="off">
              <button class="cs-settings-search-clear" type="button" data-settings-search-clear data-settings-autosave="off" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_9917fb251885da","Clear settings search") ?? "Clear settings search")}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="cs-settings-search-results" popover="manual" role="listbox" aria-label="Settings search results" data-settings-search-results data-settings-autosave="off" hidden></div>
            <nav class="cs-tabs" data-settings-subtabs-slot></nav>
          </aside>
          <main class="cs-main">
            <header class="cs-page-head"><button type="button" class="cs-page-back" data-settings-back aria-label="${escapeHtml(kitText('kit_back', 'Back'))}"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button><h2 data-settings-title></h2><span class="cs-page-tools" data-settings-tools></span></header>
            <div class="cs-card">${String(availableSettingsSections.map(sectionPaneHtml).join(''))}</div>
          </main>
        </div>
      </div>`;
    panel.innerHTML = headerHtml;
    // GP-446: the page says which category is open (and, below, the lead intake pane and the credit-fit billing view)
    // on the tab itself, so page-wide rules (connections.js, billing) key on it rather than searching the whole page.
    const markActivePane = () => { panel.dataset.csTab = $('.cs-main>.cs-card>.cs-pane.active', panel)?.dataset.settingsPane || ''; };
    markActivePane();
    panel.classList.remove('cs-credit-fit');
    // Send FirstMate a request (libraries/product-requests/requests.js): loaded when the button is first reached for.
    const requestButton = $('[data-settings-request]', panel);
    ['pointerenter', 'focus'].forEach((name) => requestButton?.addEventListener(name, () => { window.FirstMateHelp?.requests?.().catch(() => {}); }, { once:true }));
    requestButton?.addEventListener('click', () => { void window.FirstMateHelp?.sendRequest?.({ anchor:requestButton, place:'settings' }); });
    window.FirstMateSettingsPages?.installAutosave?.(panel, { source:'company-settings', inputDelay:350 });
    // Grab references
    const paneMySettings = $('#csPaneMySettings', panel);
    const paneNotifications = $('#csPaneNotifications', panel);
    window.addEventListener('fm:user-preferences:updated', (event) => {
      const width = window.Portal?.sidebarWidth?.normalize?.(event?.detail?.preferences?.sidebar_width);
      const input = paneMySettings?.querySelector('[data-my-sidebar-width]');
      const output = paneMySettings?.querySelector('[data-my-sidebar-width-output]');
      if (!width || !input || !output) return;
      input.value = String(width);
      output.textContent = ((v0) => globalThis.PlatformLanguage?.text("settings","m_0888cfd878af79",`${v0}px`,{v0}) ?? `${v0}px`)(width);
    });
    const paneCompany = $('#csPaneCompany', panel);
    const paneMoney = $('#csPaneMoney', panel);
    const paneCalls = $('#csPaneCalls', panel);
    const paneContacts = $('#csPaneContacts', panel);
    const paneAutomations = $('#csPaneAutomations', panel);
    const paneEquipment = $('#csPaneEquipment', panel);
    const paneComms = $('#csPaneComms', panel);
    const paneAssistant = $('#csPaneAssistant', panel);
    const paneChannels = $('#csPaneChannels', panel);
    const paneFeed = $('#csPaneFeed', panel);
    let paneCustomFields = null;
    const panePayroll = $('#csPanePayroll', panel);
    const paneReports = $('#csPaneReports', panel);
    const paneDocuments = $('#csPaneDocuments', panel);
    const paneConfiguration = $('#csPaneConfiguration', panel);
    const paneScheduling = $('#csPaneScheduling', panel);
    let paneTerminology = null;
    const paneScopeTemplates = $('#csPaneScopeTemplates', panel);
    const paneScopeFlags = $('#csPaneScopeFlags', panel);
    const paneCallWorkflows = null;
    const paneSms = $('#csPaneSms', panel);
    const paneDomains = $('#csPaneDomains', panel);
    const paneAppFlags = $('#csPaneAppFlags', panel);
    const panePricebook = $('#csPanePricebook', panel);
    const paneLeadImport = $('#csPaneLeadImport', panel);
    // Billing has two views: Overview (credits, subscriptions, statement) and Storage (what is stored and what it costs).
    const billingRoot = $('#csPaneBilling', panel);
    let billingPane = billingRoot;
    let paneStorage = null;
    if (billingRoot) {
      const label = (key, fallback) => escapeHtml(globalThis.PlatformLanguage?.text("settings", key, fallback) ?? fallback);
      billingRoot.innerHTML = `<nav class="fm-settings-subtabs" role="tablist" aria-label="${label('bst_billing_views', 'Billing views')}"><button class="fm-settings-subtab" type="button" role="tab" data-billing-view="overview">${label('bst_overview', 'Overview')}</button><button class="fm-settings-subtab" type="button" role="tab" data-billing-view="storage">${label('bst_storage', 'Storage')}</button></nav><div data-billing-storage-strip hidden></div><div data-billing-view-pane="overview"></div><div data-billing-view-pane="storage" hidden></div>`;
      billingPane = billingRoot.querySelector('[data-billing-view-pane="overview"]');
      paneStorage = billingRoot.querySelector('[data-billing-view-pane="storage"]');
      billingRoot.querySelectorAll('[data-billing-view]').forEach((button) => button.addEventListener('click', () => {
        showBillingView(button.dataset.billingView, { route:true });
      }));
    }
    function showBillingView(view, options = {}){
      if (!billingRoot) return;
      const next = view === 'storage' ? 'storage' : 'overview';
      viewState.billingView = next;
      billingRoot.querySelectorAll('[data-billing-view]').forEach((button) => {
        const selected = button.dataset.billingView === next;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
      });
      billingRoot.querySelectorAll('[data-billing-view-pane]').forEach((pane) => { pane.hidden = pane.dataset.billingViewPane !== next; });
      const strip = billingRoot.querySelector('[data-billing-storage-strip]');
      if (strip && next === 'storage') strip.hidden = true;
      if (next === 'overview') void refreshBillingStorageStrip();
      billingRoot.classList.toggle('billing-view-storage', next === 'storage');
      if (next === 'storage') void renderStorage();
      if (options.route && !window.Portal?.navigation?.applying) {
        try { writeSettingsRoute({ sub:'billing', settingsView:next === 'storage' ? 'storage' : '', settingsEntity:'' }, { history:'push', source:'billing-view', ownedKeys:['settingsView', 'settingsEntity'] }); } catch (_) {}
      }
    }
    if (billingPane && canPlatformBilling) {
      billingPane.innerHTML = '<div data-billing-legacy data-settings-autosave="off" hidden></div><section data-billing-workspace></section>';
    }
    const paneBilling = billingPane;
    function renderPlatformBilling(){
      const host = billingPane?.querySelector('[data-billing-workspace]');
      if (!canPlatformBilling || !host || host._billingMount) return;
      window.FirstMatePlatformBilling?.mountWorkspace(host, {
        orgId:currentOrgId(),
        credits:canBilling ? {
          statement:fetchMonthlyStatement,
          describe:row=>({title:msLedgerTitle(row),detail:msLedgerSub(row)}),
          refreshBalance:()=>window.Portal?.credits?.refreshCredits?.(),
          settings:()=>({enabled:renderBilling._base?.enabled ?? !!state.billing?.auto_topup?.enabled,
            amount:renderBilling._base?.amt ?? state.billing?.auto_topup?.topup_dollars ?? BILL_MIN,
            threshold:renderBilling._base?.th ?? state.billing?.auto_topup?.threshold_dollars ?? BILL_MIN,
            card:state.billing?.stripe?.last4 ? `${state.billing.stripe.brand || 'Card'} ending in ${state.billing.stripe.last4}` : ''}),
          open:()=>{
            renderBilling();
            const storage=billingPane.querySelector('[data-billing-legacy]');
            const card=storage?.querySelector('#blEnableToggle')?.closest('.bl-card');
            if(!card)return;
            const dialog=document.createElement('dialog');dialog.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("settings","m_8f492e9d154d37","Credit auto top-up") ?? "Credit auto top-up"));
            dialog.innerHTML=`<header class="bw-head"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_8f492e9d154d37","Credit auto top-up") ?? "Credit auto top-up")}</h3><button type="button" data-close>${(globalThis.PlatformLanguage?.htmlText("settings","m_8cb6b086a0e69c","Done") ?? "Done")}</button></header>`;
            host.querySelector('.bw').appendChild(dialog);dialog.appendChild(card);
            dialog.querySelector('[data-close]').onclick=()=>dialog.close();
            dialog.addEventListener('close',()=>{storage.appendChild(card);dialog.remove();void host._billingRefresh?.();},{once:true});
            dialog.showModal();
          }
        } : null
      });
    }
    const tabCompany  = $('#csTabCompany', panel);
    const tabMySettings = $('#csTabMySettings', panel);
    const tabPayments = $('#csTabPayments', panel);
    const tabCalls = $('#csTabCalls', panel);
    const tabContacts = $('#csTabContacts', panel);
    const tabAutomations = $('#csTabAutomations', panel);
    const tabEquipment = $('#csTabEquipment', panel);
    const tabLiveChat = $('#csTabLiveChat', panel);
    const tabComms = $('#csTabComms', panel);
    const tabAssistant = $('#csTabAssistant', panel);
    const tabChannels = $('#csTabChannels', panel);
    const tabCustomFields = null;
    const tabPayroll  = $('#csTabPayroll', panel);
    const tabReports  = $('#csTabReports', panel);
    const tabDocuments = $('#csTabDocuments', panel);
    const tabConfiguration = $('#csTabConfiguration', panel);
    const tabScheduling = $('#csTabScheduling', panel);
    const tabTerminology = null;
    const tabScopeTemplates = $('#csTabScopeTemplates', panel);
    const tabScopeFlags = $('#csTabScopeFlags', panel);
    const tabCallWorkflows = null;
    const tabStorage = $('#csTabStorage', panel);
    const tabSms = $('#csTabSms', panel);
    const tabDomains = $('#csTabDomains', panel);
    const tabAppFlags = $('#csTabAppFlags', panel);
    const tabPricebook = $('#csTabPricebook', panel);
    const tabBilling  = $('#csTabBilling', panel);
    const settingsWrap = $('.cs-wrap', panel);
    const settingsContentCard = $('.cs-main>.cs-card', panel);
    // GP-666: the field the person is typing in. On a phone the portal's header search takes over from the page's
    // own field (Portal.topbar.takeOverPhoneSearch below); the same handlers serve whichever field is in use.
    const settingsSearchField = $('[data-settings-search]', panel);
    let settingsSearchInput = settingsSearchField;
    const settingsSearchBox = () => settingsSearchInput.closest('.cs-settings-search,.platform-search');
    const settingsSearchClear = $('[data-settings-search-clear]', panel);
    const settingsSearchResults = $('[data-settings-search-results]', panel);
    const settingsSectionIds = new Set(availableSettingsSections.map((section) => section.id));
    let settingsSearchListeners = null;
    let settingsSearchMatches = [];
    let settingsSearchIndex = -1;
    const settingsSearchId = `settings-search-${Math.random().toString(36).slice(2)}`;
    settingsSearchResults.id = settingsSearchId;
    settingsSearchField.setAttribute('aria-controls', settingsSearchId);
    const closeSettingsSearch = () => {
      settingsSearchListeners?.abort();
      settingsSearchListeners = null;
      if (settingsSearchResults.matches(':popover-open')) settingsSearchResults.hidePopover();
      settingsSearchResults.hidden = true;
      settingsSearchInput.setAttribute('aria-expanded','false');
      settingsSearchInput.removeAttribute('aria-activedescendant');
      settingsSearchIndex = -1;
    };
    const positionSettingsSearch = () => {
      const rect = settingsSearchInput.getBoundingClientRect();
      if (!settingsSearchInput.isConnected || !rect.width || !rect.height) { closeSettingsSearch(); return; }
      const width = Math.min(rect.width, window.innerWidth - 16);
      settingsSearchResults.style.width = `${width}px`;
      settingsSearchResults.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
      settingsSearchResults.style.top = `${rect.bottom + 6}px`;
      settingsSearchResults.style.maxHeight = `${Math.max(0, Math.min(420, window.innerHeight - rect.bottom - 18))}px`;
    };
    const chooseSettingsSearch = (index) => {
      const item = settingsSearchMatches[index];
      if (!item) return;
      settingsSearchInput.value = '';
      settingsSearchBox()?.classList.remove('has-value');
      closeSettingsSearch();
      window.FirstMateSettingsSearch?.open?.(item, { source:'settings-sidebar-search' });
    };
    const renderSettingsSearch = () => {
      const query = String(settingsSearchInput.value || '').trim();
      settingsSearchBox()?.classList.toggle('has-value', !!settingsSearchInput.value);
      if (!query) { closeSettingsSearch(); settingsSearchMatches = []; settingsSearchResults.innerHTML = ''; return; }
      settingsSearchMatches = window.FirstMateSettingsSearch?.search?.(query, { sections:settingsSectionIds, limit:40 }) || [];
      settingsSearchIndex = -1;
      settingsSearchInput.removeAttribute('aria-activedescendant');
      settingsSearchResults.innerHTML = settingsSearchMatches.length ? settingsSearchMatches.map((item, index) => `
        <button class="cs-settings-result" type="button" role="option" aria-selected="false" tabindex="-1" id="${settingsSearchId}-${index}" data-settings-search-result="${index}">
          <strong>${escapeHtml(item.destinationTitle || item.title)}</strong>${item.matchSummary || item.description ? `<span class="cs-settings-result-description">${escapeHtml((item.matchSummary || item.description).slice(0, 160))}</span>` : ''}${item.kind === 'action' ? '' : `<small>${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_698af40b56ff68",`${v2} settings`,{v2}) ?? `${v2} settings`)(escapeHtml(item.tab))}</small>`}
        </button>`).join('') : `<div class="cs-settings-empty" role="status">${globalThis.PlatformLanguage?.htmlText("settings","m_aa396b00eb8558","No matching settings") ?? "No matching settings"}</div>`;
      settingsSearchResults.querySelectorAll('[data-settings-search-result]').forEach(button => {
        button.addEventListener('mousedown', event => event.preventDefault());
        button.addEventListener('click', () => chooseSettingsSearch(Number(button.dataset.settingsSearchResult)));
      });
      settingsSearchResults.hidden = false;
      positionSettingsSearch();
      if (!settingsSearchResults.matches(':popover-open')) settingsSearchResults.showPopover();
      settingsSearchInput.setAttribute('aria-expanded','true');
      if (!settingsSearchListeners) {
        settingsSearchListeners = new AbortController();
        const options = {capture:true, signal:settingsSearchListeners.signal};
        const outside = event => {
          if (!settingsSearchBox()?.contains(event.target) && !settingsSearchResults.contains(event.target)) closeSettingsSearch();
        };
        document.addEventListener('pointerdown', outside, options);
        document.addEventListener('focusin', outside, options);
        window.addEventListener('resize', positionSettingsSearch, options);
        window.addEventListener('scroll', event => { if (!settingsSearchResults.contains(event.target)) positionSettingsSearch(); }, options);
      }
    };
    const bindSettingsSearchInput = (input, options = {}) => {
      input.addEventListener('input', () => { settingsSearchInput = input; renderSettingsSearch(); }, options);
      input.addEventListener('focus', () => { settingsSearchInput = input; renderSettingsSearch(); }, options);
      input.addEventListener('click', () => { settingsSearchInput = input; if (settingsSearchResults.hidden) renderSettingsSearch(); }, options);
      input.addEventListener('keydown', event => {
        settingsSearchInput = input;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSettingsSearch(); return; }
        if (event.key === 'Tab') { closeSettingsSearch(); return; }
        if (event.key === 'Enter' && !settingsSearchResults.hidden && settingsSearchIndex >= 0) { event.preventDefault(); chooseSettingsSearch(settingsSearchIndex); return; }
        if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        if (settingsSearchResults.hidden) renderSettingsSearch();
        if (!settingsSearchMatches.length) return;
        settingsSearchIndex = (settingsSearchIndex + (event.key === 'ArrowDown' ? 1 : settingsSearchIndex < 0 ? 0 : -1) + settingsSearchMatches.length) % settingsSearchMatches.length;
        settingsSearchResults.querySelectorAll('[role=option]').forEach((button,index) => button.setAttribute('aria-selected', String(index === settingsSearchIndex)));
        const selected = settingsSearchResults.querySelector('[aria-selected="true"]');
        settingsSearchInput.setAttribute('aria-activedescendant', selected.id);
        selected.scrollIntoView({block:'nearest'});
      }, options);
    };
    if (settingsSearchField) bindSettingsSearchInput(settingsSearchField);
    settingsSearchClear?.addEventListener('click', () => {
      settingsSearchInput = settingsSearchField;
      settingsSearchInput.value = '';
      renderSettingsSearch();
      settingsSearchInput.focus();
    });
    // Discovery follows the same permitted sections and routes as the settings shell.
    panel.__settingsSearchCleanup?.();
    const settingsSearchAttachment = window.FirstMateSettingsSearch?.attach?.(panel,
      availableSettingsSections.map(section => ({ ...section, title:sectionTitle(section) })), readSettingsRoute);
    const unsubscribeSettingsSearch = window.FirstMateSettingsSearch?.subscribe?.(() => {
      if (!settingsSearchResults.hidden) renderSettingsSearch();
    });
    // GP-666: on a phone the Settings tab's search is the portal header's search field, saying "Search settings";
    // the page's own field is hidden there (CSS: html[data-fm-phone-search-takeover]). Not in an embedded or modal copy.
    const releaseSettingsPhoneSearch = embeddedSettings || context?.chrome === 'modal' ? null : window.Portal?.topbar?.takeOverPhoneSearch?.('company_settings', {
      placeholder:globalThis.PlatformLanguage?.text?.("settings","m_6232d2f546ad35","Search settings") ?? "Search settings",
      bind:(input) => {
        if (!panel.isConnected || !settingsSearchField) return null;
        const listeners = new AbortController();
        bindSettingsSearchInput(input, { signal:listeners.signal });
        input.setAttribute('role','combobox');
        input.setAttribute('aria-autocomplete','list');
        input.setAttribute('aria-controls', settingsSearchId);
        return () => {
          listeners.abort();
          if (settingsSearchInput === input) { closeSettingsSearch(); settingsSearchInput = settingsSearchField; }
          ['role','aria-autocomplete','aria-controls','aria-expanded','aria-activedescendant'].forEach((name) => input.removeAttribute(name));
          input.closest('.platform-search')?.classList.remove('has-value');
        };
      }
    });
    panel.__settingsSearchCleanup = () => { settingsSearchAttachment?.destroy(); unsubscribeSettingsSearch?.(); releaseSettingsPhoneSearch?.(); };
    const SETTINGS_SUBTAB_SELECTOR = '.fm-settings-subtabs,.crm-subtabs,.cti-subtabs,.fb-subtabs,.lc-subtabs,.fmcos-tabs,.cu-subnav,.wf-subtabs,.cs-pb-tabs,.li-subtabs,.cap-views,.fmp-set-pages>:first-child>.fmp-set-bar';
    let settingsSubtabsSyncQueued = false;
    /*
     * The list on the left is one component (settings-kit rail) for every category. A category's pages come from the kit
     * frame that draws them (hostKitSettings) or, where a page still has its own row of tabs, from that row: it is hidden
     * and its buttons are listed under the category instead.
     */
    const kitFrames = new Map();
    let kitPages = null, legacyPages = [];
    const settingsBack = panel.querySelector('[data-settings-back]'), settingsTitle = panel.querySelector('[data-settings-title]');
    const rail = window.FirstMateSettingsKit.rail(panel.querySelector('.cs-tabs'), {
      label:kitText('set_title', 'Settings'),
      onSection(id){
        const small = settingsWrap.dataset.size === 'small', open = navSection(sectionFor(activeTab))?.id === id;
        // On a phone a category with several pages unfolds in the list; the page is what slides in.
        if (small && sectionFor(id)?.many) { if (!open || settingsWrap.dataset.at === 'page') setSubTab(id, { stay:true }); else railNow.folded = !railNow.folded; drawRail(); return; }
        setSubTab(id); showSettingsPage();
      },
      onPage(id){ if (kitPages) kitFrames.get(activeTab)?.go(id); else legacyPages.find((page) => page.id === id)?.press(); showSettingsPage(); }
    });
    const railNow = { folded:false };
    const showSettingsPage = () => { settingsWrap.dataset.at = 'page'; };
    const showSettingsList = () => { settingsWrap.dataset.at = 'list'; drawRail(); rail.reveal(); };
    settingsBack.addEventListener('click', showSettingsList);
    function drawRail(){
      const section = navSection(sectionFor(activeTab)), pages = kitPages || legacyPages, page = kitPages ? kitFrames.get(activeTab)?.section : legacyPages.find((one) => one.on)?.id;
      const small = settingsWrap.dataset.size === 'small', many = pages.length > 1;
      rail.show({ groups:embeddedSettings ? [{ id:'one', title:'', items:railGroups().flatMap((group) => group.items).filter((item) => item.id === section?.id) }] : railGroups(), section:section?.id || '', pages:railNow.folded && small ? [] : pages, page });
      settingsWrap.toggleAttribute('data-single', embeddedSettings && !many);
      settingsTitle.textContent = (many && !['home', 'overview'].includes(page) && pages.find((one) => one.id === page)?.title) || sectionTitle(sectionFor(activeTab)) || '';
    }
    if (embeddedSettings) panel.querySelector('.cs-tabs').classList.add('is-flat');
    const settingsSize = () => {
      const wide = settingsWrap.clientWidth; if (!wide) return;
      const next = wide < 640 ? 'small' : wide < 900 ? 'medium' : 'large', before = settingsWrap.dataset.size;
      if (before === next) return;
      settingsWrap.dataset.size = next;
      if (settingsWrap.dataset.sized === undefined) { settingsWrap.dataset.sized = ''; if (next === 'small' && !readSettingsRoute().sub) settingsWrap.dataset.at = 'list'; else if (next === 'small' && embeddedSettings && !readSettingsRoute().settingsView) settingsWrap.dataset.at = 'list'; }
      if (next !== 'small') settingsWrap.dataset.at = 'page';
      drawRail();
    };
    panel.__settingsSizeObserver?.disconnect?.();
    panel.__settingsSizeObserver = new ResizeObserver(settingsSize);
    panel.__settingsSizeObserver.observe(settingsWrap);
    /**
     * An app's own settings (settings-kit), in this page: the pages behind the gear of the app, listed on the left.
     * load() resolves to what the app made with FirstMateSettingsKit.create. A link's settingsView is the page.
     */
    async function hostKitSettings(which, pane, load, failed, more = {}){
      if (!pane) return null;
      const at = readSettingsRoute(), entity = String(at.settingsEntity || '').replace(/^call-list:/, '');
      let frame = kitFrames.get(which);
      if (!frame) {
        const host = document.createElement('div');
        pane.dataset.settingsAutosave = 'off';
        pane.replaceChildren(host);
        try {
          const app = await load();
          if (!host.isConnected || kitFrames.has(which)) return kitFrames.get(which) || null;
          frame = app.mount(host, { orgId:currentOrgId(), branchId:currentBranchId(), rail:false, section:at.settingsView, page:entity, ...more,
            onBack:showSettingsList,
            onPages(handle){ kitFrames.set(which, handle); if (activeTab === which) { kitPages = handle.pages(); drawRail(); } },
            onView(view, id){ if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:which, settingsView:view, settingsEntity:id }, { history:'push', source:`${which}-settings-view`, ownedKeys:['settingsView', 'settingsEntity'] }); } });
          kitFrames.set(which, frame);
          if (activeTab === which) { kitPages = frame.pages(); drawRail(); }
        } catch (error) {
          console.error(error); kitFrames.delete(which);
          pane.innerHTML = `<div style="padding:24px" role="alert">${escapeHtml(failed)}</div>`;
          return null;
        }
      } else if (at.settingsView && (frame.section !== at.settingsView || frame.page !== entity)) frame.go(at.settingsView, entity, { quiet:true });
      return frame;
    }
    const KIT_SECTIONS = new Set(['comms', 'money']);
    /** Pages that fill the space under the title and scroll in their own parts. */
    const FILL_SECTIONS = new Set(['pricebook', 'materials', 'notifications', 'automations', 'connections', 'lead_import', 'payroll']);
    const syncSettingsSubtabs = () => {
      settingsSubtabsSyncQueued = false;
      settingsWrap.toggleAttribute('data-kit', KIT_SECTIONS.has(activeTab));
      settingsWrap.toggleAttribute('data-fill', FILL_SECTIONS.has(activeTab) || (activeTab === 'billing' && panel.classList.contains('cs-credit-fit')));
      // An editor in Payroll has a bar of its own: Back, its name and Save.
      settingsWrap.toggleAttribute('data-editing', activeTab === 'payroll' && !!panePayroll?.querySelector('.fmp-slide.under'));
      if (KIT_SECTIONS.has(activeTab)) { kitPages = kitFrames.get(activeTab)?.pages?.() || []; drawRail(); return; }
      kitPages = null;
      const activePane = panel.querySelector('[data-settings-pane].active');
      const nestedIn = sectionFor(activeTab)?.parent;
      if (nestedIn === 'configuration') renderConfiguration({ mountOnly:true });
      const parentRow = nestedIn === 'configuration' ? paneConfiguration?.querySelector('.fm-settings-subtabs') : null;
      parentRow?.querySelectorAll('button').forEach((button) => {
        // Only real changes: this runs from the observer that watches these attributes.
        const selected = button.dataset.configurationSection === activeTab;
        if (button.classList.contains('active') !== selected) button.classList.toggle('active', selected);
        if (button.getAttribute('aria-selected') !== String(selected)) button.setAttribute('aria-selected', String(selected));
      });
      const source = parentRow || (activePane
        ? Array.from(activePane.querySelectorAll(SETTINGS_SUBTAB_SELECTOR)).find((row) => row.querySelectorAll('button').length > 1)
        : null);
      if (source && source.dataset.settingsSubtabsSource !== 'true') { source.dataset.settingsSubtabsSource = 'true'; source.setAttribute('aria-hidden', 'true'); }
      legacyPages = source ? Array.from(source.querySelectorAll('button')).filter((button) => !button.hidden && pageIdOf(button)).map((button) => ({
        id:pageIdOf(button), title:(button.querySelector('span:not([class*=badge])')?.textContent || button.textContent).replace(/\s+/g, ' ').trim(), icon:/\bfa-(?!solid\b|regular\b|brands\b|fw\b)[\w-]+/.exec(button.querySelector('i')?.className || '')?.[0] || '',
        badge:button.querySelector('[class*=badge]')?.textContent.trim() || '', on:button.getAttribute('aria-selected') === 'true' || button.getAttribute('aria-checked') === 'true' || button.classList.contains('active') || button.classList.contains('on'), press:() => button.click() })) : [];
      drawRail();
    };
    const pageIdOf = (button) => button.dataset.settingsSubtabValue || Array.from(button.attributes).find((attribute) => /^data-(?:[\w-]+-)?(?:view|subtab|tab|section)$/.test(attribute.name))?.value || '';
    const scheduleSettingsSubtabsSync = () => {
      if (settingsSubtabsSyncQueued) return;
      settingsSubtabsSyncQueued = true;
      queueMicrotask(syncSettingsSubtabs);
    };
    panel.__settingsSubtabsObserver?.disconnect?.();
    panel.__settingsSubtabsObserver = new MutationObserver(scheduleSettingsSubtabsSync);
    if (settingsContentCard) panel.__settingsSubtabsObserver.observe(settingsContentCard, { childList:true, subtree:true, attributes:true, attributeFilter:['class', 'aria-selected', 'aria-checked'] });
    scheduleSettingsSubtabsSync();
    const workforceUi = {
      loaded:false,
      promise:null,
      configuration:{ revision:0, terminology:normalizeWorkforceTerminology({}), roles:[] },
      allUsers:[],
      resourceGroups:[],
      accessRoles:[],
      scopeTemplates:[],
      scopeFlags:{}
    };
    const callWorkflowUi = {
      loaded:false,
      loading:null,
      lists:[],
      selectedKey:'',
      draft:null,
      search:'',
      saving:false,
      requestSeq:0
    };
    injectCSS('company_call_workflows', `
      .cw-page{display:grid;gap:18px;color:#101828}.cw-page *{box-sizing:border-box}.cw-top{display:flex;align-items:flex-start;justify-content:space-between;gap:18px}.cw-eyebrow{margin-bottom:5px;color:#667085;font-size:10px;font-weight:950;letter-spacing:.09em;text-transform:uppercase}.cw-top h3{margin:0;font-size:24px;line-height:1.15;letter-spacing:-.02em}.cw-top p{max-width:720px;margin:6px 0 0;color:#667085;font-size:12px;line-height:1.5}.cw-top-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.cw-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:38px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:8px 12px;color:#344054;font-size:11px;font-weight:900;cursor:pointer}.cw-btn:hover{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.03)}.cw-btn.primary{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--primary-readable,var(--primary,#d93025));color:#fff}.cw-btn.primary:hover{color:#fff;filter:brightness(.96)}.cw-btn:disabled{opacity:.55;cursor:default}.cw-overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.cw-stat{position:relative;overflow:hidden;border:1px solid #e4e7ec;border-radius:12px;background:#fff;padding:13px 14px;box-shadow:0 1px 2px rgba(16,24,40,.03)}.cw-stat:before{content:'';position:absolute;inset:0 auto 0 0;width:3px;background:#98a2b3}.cw-stat.live:before{background:#12b76a}.cw-stat.calls:before{background:#2e90fa}.cw-stat.assigned:before{background:#7f56d9}.cw-stat span{display:block;color:#667085;font-size:10px;font-weight:850}.cw-stat strong{display:block;margin-top:5px;font-size:23px;line-height:1;font-weight:950;font-variant-numeric:tabular-nums}.cw-workspace{display:grid;grid-template-columns:minmax(290px,350px) minmax(0,1fr);min-height:570px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;overflow:hidden;box-shadow:0 1px 3px rgba(16,24,40,.04)}.cw-rail{display:flex;min-width:0;flex-direction:column;border-right:1px solid #e4e7ec;background:#f8fafc}.cw-rail-head{display:grid;gap:9px;padding:14px;border-bottom:1px solid #e4e7ec}.cw-rail-title{display:flex;align-items:center;justify-content:space-between;gap:10px}.cw-rail-title strong{font-size:12px}.cw-rail-title span{color:#667085;font-size:10px;font-weight:850}.cw-search{position:relative;display:flex;align-items:center}.cw-search i{position:absolute;left:11px;color:#98a2b3;font-size:11px}.cw-search input{width:100%;height:36px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:0 10px 0 32px;color:#344054;font-size:11px;font-weight:750;outline:0}.cw-search input:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}.cw-list{display:grid;gap:5px;padding:8px;overflow:auto}.cw-list-item{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:9px;align-items:center;border:1px solid transparent;border-radius:10px;background:transparent;padding:9px;text-align:left;cursor:pointer}.cw-list-item:hover{border-color:#e4e7ec;background:#fff}.cw-list-item.active{border-color:#d0d5dd;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.08)}.cw-list-icon{display:grid;place-items:center;width:36px;height:36px;border-radius:9px;background:#eef4ff;color:#3538cd}.cw-list-item[data-tone="customer"] .cw-list-icon{background:#ecfdf3;color:#067647}.cw-list-item[data-tone="followup"] .cw-list-icon{background:#f4ebff;color:#6941c6}.cw-list-copy{min-width:0}.cw-list-copy strong{display:block;overflow:hidden;color:#344054;font-size:12px;text-overflow:ellipsis;white-space:nowrap}.cw-list-copy span{display:block;margin-top:3px;overflow:hidden;color:#667085;font-size:9px;font-weight:750;text-overflow:ellipsis;white-space:nowrap}.cw-count{display:grid;place-items:center;min-width:27px;height:23px;border-radius:999px;background:#eaecf0;padding:0 7px;color:#475467;font-size:9px;font-weight:950}.cw-count.has-calls{background:#eff8ff;color:#175cd3}.cw-editor{min-width:0;padding:20px;overflow:auto}.cw-empty{display:grid;place-items:center;min-height:480px;text-align:center;color:#667085}.cw-empty i{font-size:30px;color:#d0d5dd}.cw-empty strong{display:block;margin-top:12px;color:#344054;font-size:14px}.cw-empty span{display:block;max-width:380px;margin-top:5px;font-size:11px;line-height:1.45}.cw-editor-head{display:flex;align-items:flex-start;justify-content:space-between;gap:15px;padding-bottom:17px;border-bottom:1px solid #eaecf0}.cw-editor-title{display:flex;gap:11px;min-width:0}.cw-editor-title .cw-list-icon{flex:0 0 auto}.cw-editor-title h4{margin:0;color:#101828;font-size:18px}.cw-editor-title p{margin:4px 0 0;color:#667085;font-size:10px;line-height:1.4}.cw-switch-row{display:flex;align-items:center;gap:9px;color:#475467;font-size:10px;font-weight:900}.cw-switch{position:relative;width:42px;height:24px;border:0;border-radius:999px;background:#d0d5dd;padding:0;cursor:pointer;transition:.16s ease}.cw-switch:after{content:'';position:absolute;width:18px;height:18px;left:3px;top:3px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.25);transition:.16s ease}.cw-switch.on{background:#12b76a}.cw-switch.on:after{transform:translateX(18px)}.cw-section{display:grid;gap:11px;padding:18px 0;border-bottom:1px solid #eaecf0}.cw-section:last-child{border-bottom:0}.cw-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.cw-section-head strong{display:block;color:#344054;font-size:12px}.cw-section-head span{display:block;margin-top:3px;color:#667085;font-size:9.5px;line-height:1.4}.cw-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px}.cw-form-grid .wide{grid-column:1/-1}.cw-field{display:grid;gap:6px;min-width:0}.cw-field>span{color:#475467;font-size:10px;font-weight:900}.cw-field input,.cw-field select,.cw-field textarea{width:100%;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:9px 10px;color:#344054;font:750 12px/1.4 inherit;outline:0}.cw-field input,.cw-field select{height:39px}.cw-field textarea{min-height:72px;resize:vertical}.cw-field input:focus,.cw-field select:focus,.cw-field textarea:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.09)}.cw-field input[readonly]{background:#f8fafc;color:#667085}.cw-visual-row{display:flex;align-items:center;gap:5px;flex-wrap:nowrap;min-height:36px}.cw-visual-option{position:relative;display:grid;place-items:center;flex:0 0 35px;width:35px;height:35px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#667085;font-size:13px;cursor:pointer}.cw-visual-option.selected{border-color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.05);color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 2px rgba(var(--primary-rgb,217,48,37),.10)}.cw-visual-option.tone{border-radius:999px;background:var(--call-tone);box-shadow:inset 0 0 0 3px #fff,0 0 0 1px #d0d5dd}.cw-visual-option.tone.selected{border-color:#fff;box-shadow:inset 0 0 0 3px #fff,0 0 0 3px var(--call-tone)}.cw-visual-option.tone.selected:after{content:'\f00c';color:#fff;font-family:'Font Awesome 6 Free';font-size:10px;font-weight:900;text-shadow:0 1px 2px rgba(0,0,0,.28)}.cw-assignment-summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.cw-mode{border:1px solid #d0d5dd;border-radius:999px;background:#fff;padding:7px 10px;color:#475467;font-size:10px;font-weight:900;cursor:pointer}.cw-mode.active{border-color:#84adff;background:#eef4ff;color:#3538cd}.cw-choice-group{display:grid;gap:7px}.cw-choice-label{color:#667085;font-size:9px;font-weight:950;text-transform:uppercase;letter-spacing:.04em}.cw-chips{display:flex;gap:6px;flex-wrap:wrap}.cw-chip{border:1px solid #d0d5dd;border-radius:999px;background:#fff;padding:7px 10px;color:#475467;font-size:9.5px;font-weight:850;cursor:pointer}.cw-chip:hover{border-color:#98a2b3}.cw-chip.selected{border-color:#84adff;background:#eef4ff;color:#3538cd;box-shadow:0 0 0 1px #d1e0ff}.cw-origin{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:10px;align-items:center;border:1px solid #e4e7ec;border-radius:10px;background:#f8fafc;padding:11px}.cw-origin i{display:grid;place-items:center;width:36px;height:36px;border-radius:9px;background:#fff;color:#667085}.cw-origin strong{display:block;color:#344054;font-size:11px}.cw-origin span{display:block;margin-top:3px;color:#667085;font-size:9px;line-height:1.4}.cw-key{border-radius:6px;background:#eaecf0;padding:5px 7px;color:#475467;font:850 9px/1 monospace}.cw-editor-actions{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:17px}.cw-status{min-height:15px;color:#667085;font-size:10px;font-weight:850}.cw-action-row{display:flex;gap:8px;flex-wrap:wrap}.cw-loading{display:grid;place-items:center;min-height:520px;color:#667085;font-size:12px;font-weight:850}.cw-error{border:1px solid #fecdca;border-radius:11px;background:#fef3f2;padding:12px;color:#b42318;font-size:11px}.cw-flow{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.cw-flow-step{border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:10px}.cw-flow-step i{color:#667085}.cw-flow-step strong{display:block;margin-top:7px;color:#344054;font-size:10px}.cw-flow-step span{display:block;margin-top:3px;color:#667085;font-size:9px;line-height:1.4}@media(max-width:980px){.cw-workspace{grid-template-columns:1fr}.cw-rail{max-height:310px;border-right:0;border-bottom:1px solid #e4e7ec}.cw-list{grid-template-columns:repeat(2,minmax(0,1fr))}.cw-overview{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:680px){.cw-top{flex-direction:column}.cw-top-actions{width:100%;justify-content:stretch}.cw-top-actions .cw-btn{flex:1}.cw-list{grid-template-columns:1fr}.cw-editor{padding:14px}.cw-form-grid,.cw-flow{grid-template-columns:1fr}.cw-form-grid .wide{grid-column:auto}.cw-editor-head,.cw-editor-actions{align-items:stretch;flex-direction:column}.cw-switch-row{justify-content:space-between}.cw-action-row .cw-btn{flex:1}}
    `);
    injectCSS('company_call_workflows_visual_fix', `.cw-field:has(>select[data-cw-field="tone"]){display:none}`);
    const workforceRecords = (result, ...keys) => {
      for (const key of keys) {
        if (Array.isArray(result?.[key])) return result[key];
        if (Array.isArray(result?.data?.[key])) return result.data[key];
        if (Array.isArray(result?.settings?.[key])) return result.settings[key];
        if (Array.isArray(result?.configuration?.[key])) return result.configuration[key];
      }
      return Array.isArray(result) ? result : [];
    };
    const workforceActiveAccessRoles = () => workforceArray(workforceUi.accessRoles)
      .filter((role) => workforceText(role.status, 'active') !== 'archived' && !role.archived_at)
      .sort((left, right) => workforceText(left.name, left.id).localeCompare(workforceText(right.name, right.id)));
    async function loadWorkforceContext(options = {}){
      if (workforceUi.loaded && !options.refresh) return workforceUi;
      if (workforceUi.promise && !options.refresh) return workforceUi.promise;
      const orgId = currentOrgId();
      const branchId = currentBranchId();
      if (!orgId || !window.PlatformAPI?.workforce) return workforceUi;
      workforceUi.promise = (async () => {
        const [configurationResult, profileUsersResult, groupsResult, accessResult, scopesResult, scopeFlagsResult] = await Promise.allSettled([
          window.PlatformAPI.workforce.configuration?.(orgId, branchId),
          window.PlatformAPI.workforce.users?.(orgId, branchId),
          window.PlatformAPI.workforce.resourceGroups?.(orgId, branchId),
          window.PlatformAPI.workforce.accessCatalog?.(orgId),
          window.PlatformAPI.scopes?.list?.(orgId, branchId, { include_disabled:true, includeDisabled:true }),
          window.PlatformAPI.scopes?.flags?.(orgId, branchId)
        ]);
        if (configurationResult.status === 'fulfilled' && configurationResult.value) {
          const source = configurationResult.value?.configuration || configurationResult.value;
          workforceUi.configuration = {
            ...workforceObject(source),
            revision:Number(source?.revision || 0),
            terminology:normalizeWorkforceTerminology(source?.terminology),
            roles:workforceRecords(source, 'roles', 'member_roles')
          };
        }
        if (profileUsersResult.status === 'fulfilled' && profileUsersResult.value) workforceUi.allUsers = workforceRecords(profileUsersResult.value, 'users', 'workforce_users', 'profiles').map(platformUserFromDocument);
        if (groupsResult.status === 'fulfilled') workforceUi.resourceGroups = workforceRecords(groupsResult.value, 'resource_groups', 'groups').map((entry) => ({ ...workforceObject(entry?.data), ...entry }));
        if (accessResult.status === 'fulfilled') {
          workforceUi.accessRoles = workforceRecords(accessResult.value, 'roles', 'access_roles').map((entry) => ({ ...entry }));
        }
        if (scopesResult.status === 'fulfilled') workforceUi.scopeTemplates = workforceRecords(scopesResult.value, 'templates', 'scope_templates').map((entry) => ({ ...workforceObject(entry?.definition), ...entry }));
        if (scopeFlagsResult.status === 'fulfilled') {
          const result = scopeFlagsResult.value || {};
          const explicitFlags = workforceObject(result?.flags || result?.configuration?.flags || result?.scope_flags);
          const catalog = Array.isArray(result?.catalog) ? result.catalog : Array.isArray(result?.scope_catalog) ? result.scope_catalog : [];
          workforceUi.scopeFlags = Object.keys(explicitFlags).length ? explicitFlags : Object.fromEntries(catalog.map((entry) => [workforceText(entry?.id, entry?.template_id), entry?.enabled !== false]).filter(([id]) => id));
        }
        workforceUi.loaded = true;
        return workforceUi;
      })().finally(() => { workforceUi.promise = null; });
      return workforceUi.promise;
    }
    // SMS registration (10DLC): the registration page and its workflow live in sms-registration.js, which the
    // Communications setup opens too (FM-510). Made on first use, as these functions were declared in place.
    let smsKit = null;
    const smsRegistration = () => smsKit ||= window.FirstMateSmsRegistration.create({
      escapeHtml, showToast, appFlag, currentOrgId, canPlatformBilling, readSettingsRoute, writeSettingsRoute, organizationBusinessAddressFromState,
      paneSms: () => paneSms, activeTab: () => activeTab, state: () => state,
      // GP-149: a submitted registration filled the company's empty phone or address; show it, so a later save keeps it.
      organizationContactFilled: (filled = {}) => {
        if (filled.phone && !String(state.company_phone || '').trim()) state.company_phone = filled.phone;
        if (filled.business_address && !Object.values(organizationBusinessAddressFromState()).some(Boolean)) {
          state.company_business_address = normalizeOrganizationBusinessAddress(filled.business_address);
          state.company_address = formatOrganizationBusinessAddress(state.company_business_address);
        }
        renderCompany({ writeInputs:true, forceLogo:false, publish:false });
      }
    });
    function formatPhoneUS(raw){ return smsRegistration().formatPhoneUS(raw); }
    function renderSmsSettings(){ return smsRegistration().renderSmsSettings(); }
    let pricebookAgent = null;
    function renderPricebook(){
      if (!panePricebook) return;
      const pricebook = window.FirstMatePricebook || window.Portal?.modules?.pricebook;
      if (!pricebook?.mount) {
        panePricebook.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_49b96a955fa1c6","Pricebook library is unavailable.") ?? "Pricebook library is unavailable.")}</div>`;
        return;
      }
      pricebook.configure?.({ currentOrganizationId:currentOrgId });
      // The price book agent (pricebook-agent.js): docked beside the open item when the organization has the assistant.
      try { pricebookAgent?.destroy(); } catch (error) {}
      pricebookAgent = window.FirstMatePricebookAgent?.prepare?.({ orgId:currentOrgId }) || null;
      const pricebookHandle = pricebook.mount(panePricebook, { ...(pricebookAgent?.options || {}), dockIcon:'fa-wand-magic-sparkles', dockHideLabel:(globalThis.PlatformLanguage?.text("settings","pb_dock_hide_assistant","Hide assistant") ?? "Hide assistant"), dockShowLabel:(globalThis.PlatformLanguage?.text("settings","pb_dock_show_assistant","Show assistant") ?? "Show assistant"), title:(globalThis.PlatformLanguage?.text("settings","m_5bdcd2418294b6","Organization Price Book") ?? "Organization Price Book"), subtitle:(globalThis.PlatformLanguage?.text("settings","m_4648c0ba4fc09e","Company pricing linked to the global market book. Artifact lines snapshot by default.") ?? "Company pricing linked to the global market book. Artifact lines snapshot by default.") });
      pricebookAgent?.attach(pricebookHandle);
      panePricebook.insertAdjacentHTML('afterbegin', `
        <div class="cs-pb-tabs">
          <button type="button" class="cs-pb-tab active" data-pb-view="editor"><i class="fas fa-list"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_2e3cdf6cfab114"," Organization Price Book") ?? " Organization Price Book")}</button>
          <button type="button" class="cs-pb-tab" data-pb-view="generate"><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_859223eac49af9"," Generate from proposals") ?? " Generate from proposals")}</button>
          <button type="button" class="cs-pb-tab" data-pb-view="suppliers"><i class="fas fa-truck"></i> Suppliers</button>
          <button type="button" class="cs-pb-tab" data-pb-reset style="margin-left:auto"><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_7c7b14aaccaafb"," Reset to global") ?? " Reset to global")}</button>
        </div>`);
      panePricebook.insertAdjacentHTML('beforeend', '<div data-pb-pane="generate" hidden></div><div data-pb-pane="suppliers" hidden style="flex:1 1 auto;min-height:0"></div>');
      const editorPane = panePricebook.querySelector(':scope > .pb-win');
      const generatorPane = panePricebook.querySelector('[data-pb-pane="generate"]');
      const suppliersPane = panePricebook.querySelector('[data-pb-pane="suppliers"]');
      // The supplier editor is its own script, loaded the first time its tab is opened.
      let suppliersRequested = false;
      const openSuppliers = () => {
        if (suppliersRequested) return;
        suppliersRequested = true;
        const start = () => window.FirstMateSupplierSettings.mount(suppliersPane, { orgId:() => currentOrgId(), pricebook, toast:showToast });
        if (window.FirstMateSupplierSettings) { start(); return; }
        suppliersPane.textContent = 'Loading suppliers…';
        const base = document.querySelector('script[src*="apps/settings/company.js"]')?.src || `${location.origin}/libraries/apps/settings/company.js`;
        const script = document.createElement('script');
        script.src = new URL('./suppliers.js?v=20261125-gp246', base).href;
        script.onload = start;
        script.onerror = () => { suppliersRequested = false; suppliersPane.textContent = 'The supplier editor could not load.'; };
        document.head.append(script);
      };
      panePricebook.querySelector('[data-pb-reset]')?.addEventListener('click', async (event) => {
        if (!window.confirm((globalThis.PlatformLanguage?.text("settings","m_697dab6fe9bc16","Reset this organization price book to the current global market catalog? All company overrides will be permanently removed.") ?? "Reset this organization price book to the current global market catalog? All company overrides will be permanently removed."))) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await pricebook.resetToDefaults();
          showToast((globalThis.PlatformLanguage?.text("settings","m_8466a8eb4c2a5a","Pricebook reset") ?? "Pricebook reset"), (globalThis.PlatformLanguage?.text("settings","m_5fe873a2024b45","The pricebook now matches the global defaults.") ?? "The pricebook now matches the global defaults."), true);
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_e03fbe1d9dc22d","Reset failed") ?? "Reset failed"), error?.message || 'Could not reset the pricebook.', false);
        } finally {
          button.disabled = false;
        }
      });
      const files = [];
      let generatedItems = [];
      const renderGenerator = (message = '') => {
        generatorPane.innerHTML = `
          <div class="cs-pb-generator">
            <section class="cs-pb-gen-card">
              <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_8092a6379302a4","Build from proposal samples") ?? "Build from proposal samples")}</h3>
              <p>${(globalThis.PlatformLanguage?.htmlText("settings","m_1b998c4057bfb6","Add completed proposals in any of the supported formats. More samples help the model distinguish repeatable pricebook items from one-off charges.") ?? "Add completed proposals in any of the supported formats. More samples help the model distinguish repeatable pricebook items from one-off charges.")}</p>
              <label class="cs-pb-drop"><input type="file" data-pb-files multiple accept=".pdf,.txt,.csv,.json,.doc,.docx,.rtf,image/*" hidden><i class="fas fa-cloud-arrow-up"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_68af89bfe43398","Choose proposal files") ?? "Choose proposal files")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_3952c4b137a2d0","Up to 20 files, 10 MB each · PDF, documents, images, CSV or text") ?? "Up to 20 files, 10 MB each · PDF, documents, images, CSV or text")}</span></label>
              <div class="cs-pb-file-list">${String(files.map((file) => `<div class="cs-pb-file"><span>${escapeHtml(file.name)}</span><span>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_d544a95aa33846",`${v1} KB`,{v1}) ?? `${v1} KB`)((file.size/1024).toFixed(0))}</span></div>`).join(''))}</div>
              <textarea class="cs-pb-raw" data-pb-raw placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_b39fe8ec7a55e2","Or paste raw proposal text, CSV, JSON, or exported line items here...") ?? "Or paste raw proposal text, CSV, JSON, or exported line items here...")}"></textarea>
              <div class="cs-pb-gen-actions"><button type="button" class="cs-pb-gen-btn primary" data-pb-generate><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4371cab2d1a460"," Generate draft") ?? " Generate draft")}</button></div>
              ${String(message ? `<div class="cs-pb-warning">${escapeHtml(message)}</div>` : '')}
            </section>
            <section class="cs-pb-gen-card">
              <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_638d894d8b0bda","Review generated items") ?? "Review generated items")}</h3>
              <p>${(globalThis.PlatformLanguage?.htmlText("settings","m_91582f48d05802","Nothing is saved until you approve the selected rows. Adjust price and unit before applying.") ?? "Nothing is saved until you approve the selected rows. Adjust price and unit before applying.")}</p>
              <div class="cs-pb-results">${String(generatedItems.length ? generatedItems.map((item, index) => `
                <div class="cs-pb-result">
                  <input type="checkbox" data-pb-select="${index}" checked>
                  <div><strong>${escapeHtml(item.name)}</strong><span>${((v2,v3,v4) => globalThis.PlatformLanguage?.htmlText("settings","m_0150f0a441f9d7",`${v2} · ${v3}% confidence${v4}`,{v2,v3,v4}) ?? `${v2} · ${v3}% confidence${v4}`)(escapeHtml(item.category.replaceAll('_',' ')),Math.round(Number(item.generation?.confidence || 0)*100),item.generation?.evidence ? ` · ${escapeHtml(item.generation.evidence)}` : '')}</span></div>
                  <input type="number" min="0" step="0.01" value="${Number(item.unitPrice || 0).toFixed(2)}" data-pb-price="${index}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_bc7b189271d609","Unit price") ?? "Unit price")}">
                  <select data-pb-unit="${index}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_4b91b73dae1ff3","Unit") ?? "Unit")}">${['sq','lf','ea','bundle','hour'].map((unit) => `<option value="${unit}" ${item.unit===unit?'selected':''}>${unit}</option>`).join('')}</select>
                </div>`).join('') : `<div class="cs-pb-empty"><i class="fas fa-wand-magic-sparkles"></i><br><br>${(globalThis.PlatformLanguage?.htmlText("settings","m_74e64bea0a67c7","Your generated draft will appear here.") ?? "Your generated draft will appear here.")}</div>`)}</div>
              ${String(generatedItems.length ? `<div class="cs-pb-gen-actions"><button type="button" class="cs-pb-gen-btn primary" data-pb-apply="merge">${(globalThis.PlatformLanguage?.htmlText("settings","m_79ae271f1578cf","Merge selected") ?? "Merge selected")}</button><button type="button" class="cs-pb-gen-btn" data-pb-apply="replace">${(globalThis.PlatformLanguage?.htmlText("settings","m_1d0dc4b718bcdb","Replace pricebook") ?? "Replace pricebook")}</button></div>` : '')}
            </section>
          </div>`;
        generatorPane.querySelector('[data-pb-files]')?.addEventListener('change', (event) => {
          files.splice(0, files.length, ...Array.from(event.target.files || []).slice(0, 20));
          renderGenerator();
        });
        generatorPane.querySelector('[data-pb-generate]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          const raw = String(generatorPane.querySelector('[data-pb-raw]')?.value || '').trim();
          if (!files.length && !raw) return renderGenerator('Add at least one proposal file or paste proposal data first.');
          button.disabled = true; button.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Analyzing samples...';
          try {
            const encoded = await Promise.all(files.map((file) => new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve({ name:file.name, content_type:file.type, data_base64:String(reader.result || '').split(',')[1] || '' });
              reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}`));
              reader.readAsDataURL(file);
            })));
            if (raw) encoded.push({ name:'pasted-proposal.txt', content_type:'text/plain', text:raw });
            const result = await window.PlatformAPI.request(`/organizations/${encodeURIComponent(currentOrgId())}/branches/${encodeURIComponent(currentBranchId())}/pricebook/generate`, { method:'POST', body:{ samples:encoded } });
            generatedItems = Array.isArray(result?.generation?.items) ? result.generation.items : [];
            renderGenerator((result?.generation?.warnings || []).join(' '));
          } catch (error) { renderGenerator(error?.message || 'Pricebook generation failed.'); }
        });
        generatorPane.querySelectorAll('[data-pb-apply]').forEach((button) => button.addEventListener('click', () => {
          const selected = generatedItems.filter((item, index) => generatorPane.querySelector(`[data-pb-select="${index}"]`)?.checked).map((item, index) => {
            const originalIndex = generatedItems.indexOf(item);
            return { ...item, unitPrice:Number(generatorPane.querySelector(`[data-pb-price="${originalIndex}"]`)?.value || 0), unit:String(generatorPane.querySelector(`[data-pb-unit="${originalIndex}"]`)?.value || item.unit) };
          });
          if (!selected.length) return showToast((globalThis.PlatformLanguage?.text("settings","m_d0dd7cc24f327a","Nothing selected") ?? "Nothing selected"), (globalThis.PlatformLanguage?.text("settings","m_d9f7b47906f0ef","Select at least one generated item.") ?? "Select at least one generated item."), false);
          if (button.dataset.pbApply === 'replace' && !window.confirm(((v0) => globalThis.PlatformLanguage?.text("settings","m_78c4dd3e97fa66",`Replace the current pricebook with ${v0} selected item(s)?`,{v0}) ?? `Replace the current pricebook with ${v0} selected item(s)?`)(selected.length))) return;
          pricebook.importItems(selected, { mode:button.dataset.pbApply });
          showToast((globalThis.PlatformLanguage?.text("settings","m_ded485f8d09977","Pricebook updated") ?? "Pricebook updated"), ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_999bdb7a14425e",`${v0} generated item(s) were ${v1}.`,{v0,v1}) ?? `${v0} generated item(s) were ${v1}.`)(selected.length,button.dataset.pbApply === 'replace' ? 'applied' : 'merged'), true);
          panePricebook.querySelector('[data-pb-view="editor"]')?.click();
        }));
      };
      renderGenerator();
      panePricebook.querySelectorAll('[data-pb-view]').forEach((button) => button.addEventListener('click', () => {
        const view = button.dataset.pbView;
        if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'pricebook', settingsView:view, settingsEntity:'' }, { history:'push', source:'pricebook-settings-view' });
        panePricebook.querySelectorAll('[data-pb-view]').forEach((entry) => entry.classList.toggle('active', entry === button));
        editorPane.hidden = view !== 'editor'; generatorPane.hidden = view !== 'generate'; suppliersPane.hidden = view !== 'suppliers';
        if (view === 'suppliers') openSuppliers();
      }));
      const routedView = ['generate', 'suppliers'].includes(readSettingsRoute().settingsView) ? readSettingsRoute().settingsView : 'editor';
      panePricebook.querySelectorAll('[data-pb-view]').forEach((entry) => entry.classList.toggle('active', entry.dataset.pbView === routedView));
      editorPane.hidden = routedView !== 'editor';
      generatorPane.hidden = routedView !== 'generate';
      suppliersPane.hidden = routedView !== 'suppliers';
      if (routedView === 'suppliers') openSuppliers();
    }
    // The Financials app's own settings (apps/finance/settings.js). Links to the page that used to be here keep working:
    // payments and accounts were its two tabs, manage the processor's portal.
    async function renderMoneySettings(){
      const at = readSettingsRoute(), old = { payments:['online', ''], accounts:['online', ''], manage:['online', 'account'] }[at.settingsView], workflow = String(at.workflow || '');
      const to = workflow === 'money_portal' ? ['online', 'account'] : old || (workflow === 'money_onboarding' ? ['online', ''] : null);
      if (to || workflow.startsWith('money_')) writeSettingsRoute({ sub:'money', settingsView:to?.[0] || at.settingsView, settingsEntity:to ? to[1] : at.settingsEntity, workflow:'', workflow_step:'' }, { source:'financials-settings-link', ownedKeys:['settingsView', 'settingsEntity', 'workflow', 'workflow_step'] });
      if (workflow && embeddedSettings) embeddedRoute.workflow = '';
      await hostKitSettings('money', paneMoney, () => window.FirstMateFinance.settings(), settingsText('financials_failed', 'Financials settings failed to load.'), { context:{ orgId:currentOrgId() }, scope:{} });
      if (workflow === 'money_onboarding') void window.FirstMatePaymentsSetup?.open?.({ orgId:currentOrgId() });
    }
    async function renderDocumentSettings(){
      if (!paneDocuments) return;
      const orgId = currentOrgId();
      const branchId = currentBranchId();
      const moduleId = 'document_settings';
      const normalize = (input = {}) => ({
        ...input,
        send_include_pdf: input.send_include_pdf !== false,
        send_include_portal: input.send_include_portal !== false,
        completion_message: String(input.completion_message ?? '{{company}} will reach out with next steps.').trim(),
        required_documents: (Array.isArray(input?.required_documents) ? input.required_documents : [])
          .map((item, index) => {
            const label = String(item?.label || item?.name || 'Required Document').trim() || 'Required Document';
            return {
              key: String(item?.key || item?.id || label || `required_${index + 1}`).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || `required_${index + 1}`,
              label,
              document_type: String(item?.document_type || item?.type || 'required').trim() || 'required',
              enabled: item?.enabled !== false
            };
          })
      });
      paneDocuments.innerHTML = `<div class="cs-section"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_059237092155b4","Document Settings") ?? "Document Settings")}</h3><p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_a7af770ccd199f","Loading required document settings...") ?? "Loading required document settings...")}</p></div>`;
      let settings = normalize({});
      try {
        if (orgId && window.PlatformAPI?.branchModules?.get) {
          const optional = promise => promise.catch(error => { if (Number(error?.status) === 404) return null; throw error; });
          const [result, legacy] = await Promise.all([
            optional(window.PlatformAPI.branchModules.get(orgId, branchId, moduleId)),
            optional(window.PlatformAPI.branchModules.get(orgId, branchId, 'presentation_style'))
          ]);
          const old = legacy?.module?.data?.proposal_defaults || legacy?.data?.proposal_defaults || {};
          settings = normalize({ send_include_pdf: old.send_include_pdf, send_include_portal: old.send_include_portal, completion_message: old.completion_message, ...(result?.module?.data || result?.data || {}) });
        }
      } catch (error) {
        if (Number(error?.status || 0) !== 404) {
          paneDocuments.innerHTML = `<div class="cs-note">${escapeHtml(error?.message || 'Could not load document settings.')}</div>`;
          return;
        }
      }
      const renderRows = (statusText = '') => {
        paneDocuments.innerHTML = `
          <div class="cs-section">
            <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_059237092155b4","Document Settings") ?? "Document Settings")}</h3>
            <p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_f756e0e6b41ad7","Define branch-level required documents. Missing enabled items appear as required placeholders in each project's Docs tab.") ?? "Define branch-level required documents. Missing enabled items appear as required placeholders in each project's Docs tab.")}</p>
            <div class="cs-grid">
              <label class="li-switch-row"><div><div class="cs-lbl">Include PDF by default</div><div class="cs-note">Preselect Attach PDF when sending any document.</div></div><span class="li-switch"><input id="docSendPdfDefault" type="checkbox" ${settings.send_include_pdf ? 'checked' : ''}><span class="li-slider"></span></span></label>
              <label class="li-switch-row"><div><div class="cs-lbl">Include portal link by default</div><div class="cs-note">Preselect the customer portal link when sending any document.</div></div><span class="li-switch"><input id="docSendPortalDefault" type="checkbox" ${settings.send_include_portal ? 'checked' : ''}><span class="li-slider"></span></span></label>
              <label class="cs-row"><span class="cs-lbl">Customer completion message</span><textarea class="cs-in" id="docCompletionMessage" style="height:76px;resize:vertical">${escapeHtml(settings.completion_message)}</textarea><span class="cs-note">Shown after required signing and initial payment steps are complete. Use {{company}} for your company name. Leave empty to hide.</span></label>
            </div>
            <div class="cfg-actions"><button class="cs-btn" id="docReqAdd" type="button"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_16edb090d5e1de"," Add Required Document") ?? " Add Required Document")}</button></div>
            <div class="cs-grid" id="docReqRows">
              ${String(settings.required_documents.map((item, index) => `
                <div class="li-switch-row" data-doc-req-row="${index}">
                  <div class="cs-grid" style="flex:1;grid-template-columns:minmax(180px,1fr) 150px;gap:10px">
                    <div class="cs-row"><div class="cs-lbl">${(globalThis.PlatformLanguage?.htmlText("settings","m_9fd79f4276d659","Label") ?? "Label")}</div><input class="cs-in" data-doc-req-label value="${escapeHtml(item.label)}"></div>
                    <div class="cs-row"><div class="cs-lbl">${(globalThis.PlatformLanguage?.htmlText("settings","m_2e88df13ca7101","Type") ?? "Type")}</div><input class="cs-in" data-doc-req-type value="${escapeHtml(item.document_type)}"></div>
                  </div>
                  <span class="li-switch"><input data-doc-req-enabled type="checkbox" ${item.enabled ? 'checked' : ''}><span class="li-slider"></span></span>
                </div>
              `).join('') || `<p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_d074d20cdb6eb1","No required documents configured.") ?? "No required documents configured.")}</p>`)}
            </div>
            <div class="li-actions">
              <button class="cs-btn primary" id="docReqSave" type="button"><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_6d6154a3b013a0"," Save Document Settings") ?? " Save Document Settings")}</button>
              <span class="cs-note" id="docReqStatus">${String(escapeHtml(statusText))}</span>
            </div>
          </div>`;
        const collectDefaults = () => ({ ...settings, send_include_pdf: !!paneDocuments.querySelector('#docSendPdfDefault')?.checked, send_include_portal: !!paneDocuments.querySelector('#docSendPortalDefault')?.checked, completion_message: String(paneDocuments.querySelector('#docCompletionMessage')?.value ?? '').trim() });
        paneDocuments.querySelector('#docReqAdd')?.addEventListener('click', () => {
          settings = collectDefaults();
          settings.required_documents.push({ key: `required_${settings.required_documents.length + 1}`, label: (globalThis.PlatformLanguage?.text("settings","m_ab5cacd426da5a","Required Document") ?? "Required Document"), document_type: 'required', enabled: true });
          renderRows();
        });
        paneDocuments.querySelector('#docReqSave')?.addEventListener('click', async () => {
          const rows = [...paneDocuments.querySelectorAll('[data-doc-req-row]')];
          settings = normalize({
            ...collectDefaults(),
            required_documents: rows.map((row, index) => {
              const label = String(row.querySelector('[data-doc-req-label]')?.value || 'Required Document').trim() || 'Required Document';
              return {
                key: label.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || `required_${index + 1}`,
                label,
                document_type: String(row.querySelector('[data-doc-req-type]')?.value || 'required').trim() || 'required',
                enabled: !!row.querySelector('[data-doc-req-enabled]')?.checked
              };
            })
          });
          const status = paneDocuments.querySelector('#docReqStatus');
          try {
            status.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
            if (!orgId || !window.PlatformAPI?.branchModules?.save) throw new Error('Platform API is unavailable.');
            await window.PlatformAPI.branchModules.save(orgId, branchId, moduleId, settings, { kind: 'branch_document_settings', source: 'company_settings' });
            window.dispatchEvent(new CustomEvent('fm:document-settings:updated', { detail: settings }));
            showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_3c77d5d8f7f806","Document settings updated.") ?? "Document settings updated."), true);
            renderRows('Saved.');
          } catch (error) {
            status.textContent = error?.message || 'Could not save document settings.';
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), status.textContent, false);
          }
        });
      };
      renderRows();
    }
    async function renderLegacyConfiguration(){
      if (!paneConfiguration) return;
      const orgId = String(window.__APP?.userOrgId || '').trim();
      const branchId = String(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default').trim() || 'default';
      const moduleId = 'project_configuration';
      const normalize = (config) => {
        const mode = String(config?.title_mode || 'all_contacts').trim();
        const celebrationMode = String(config?.celebrations_mode || config?.celebrations?.mode || 'on').trim();
        return {
          ...(config && typeof config === 'object' ? config : {}),
          default_project_tray: String(config?.default_project_tray ?? 'notes'),
          title_mode: ['all_contacts', 'customer_name', 'address', 'manual'].includes(mode) ? mode : 'all_contacts',
          celebrations_mode: ['on', 'small_only', 'off'].includes(celebrationMode) ? celebrationMode : 'on'
        };
      };
      let config = normalize(null);
      paneConfiguration.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_a4749f5be449ec","Loading configuration...") ?? "Loading configuration...")}</div>`;
      try {
        if (!orgId || !window.PlatformAPI?.branchModules?.get || !window.PlatformAPI?.branchModules?.save) throw new Error('Platform API is unavailable.');
        const doc = await window.PlatformAPI.branchModules.get(orgId, branchId, moduleId);
        config = normalize(doc?.data || doc || {});
      } catch (e) {
        if (Number(e?.status || 0) !== 404) {
          paneConfiguration.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_dfaed89f4e1139","Configuration could not be loaded.") ?? "Configuration could not be loaded.")}</div>`;
          return;
        }
      }
      const render = (saving = false) => {
        const options = [
          ['all_contacts', 'All Contacts', 'Use all contact names, grouping shared last names.'],
          ['customer_name', 'Primary Contact', 'Use the primary contact name. Falls back to address when no name is available.'],
          ['address', 'Address', 'Use the property address. Falls back to primary contact name when no address is available.'],
          ['manual', 'Manual', 'Show an editable project title field and keep saved overrides.']
        ];
        const celebrationOptions = [
          ['on', 'On', 'Allow small and large celebrations.'],
          ['small_only', 'Small only', 'Demote large celebrations to the small ding.'],
          ['off', 'Off', 'Suppress trigger-driven celebrations.']
        ];
        paneConfiguration.innerHTML = `
          <div class="cs-section">
            <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_4f7d73a2b4076d","Project Titles") ?? "Project Titles")}</h3>
            <p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_791b98ba582df3","Choose how project titles render across this branch. Customer name is the default for new branches.") ?? "Choose how project titles render across this branch. Customer name is the default for new branches.")}</p>
            <div class="cfg-options">
              ${String(options.map(([value, label, description]) => `
                <button type="button" class="cfg-option ${config.title_mode === value ? 'active' : ''}" data-title-mode="${escapeHtml(value)}">
                  <strong>${escapeHtml(label)}</strong>
                  <span>${escapeHtml(description)}</span>
                </button>
              `).join(''))}
            </div>
            <h3 style="margin-top:22px">${(globalThis.PlatformLanguage?.htmlText("settings","m_ef207345c8196c","Celebrations") ?? "Celebrations")}</h3>
            <p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_028b76f691b556","Control celebratory sounds and effects for this branch. Trigger-driven celebrations respect this setting.") ?? "Control celebratory sounds and effects for this branch. Trigger-driven celebrations respect this setting.")}</p>
            <div class="cfg-options">
              ${String(celebrationOptions.map(([value, label, description]) => `
                <button type="button" class="cfg-option ${config.celebrations_mode === value ? 'active' : ''}" data-celebrations-mode="${escapeHtml(value)}">
                  <strong>${escapeHtml(label)}</strong>
                  <span>${escapeHtml(description)}</span>
                </button>
              `).join(''))}
            </div>
            <div class="cfg-actions">
              <button type="button" class="cs-btn" id="cfgTestSmallCelebration"><i class="fas fa-music"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_99e39f6e41bb4b"," Test Small") ?? " Test Small")}</button>
              <button type="button" class="cs-btn" id="cfgTestLargeCelebration"><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_d8d5399e87e05e"," Test Large") ?? " Test Large")}</button>
            </div>
            <div class="cfg-actions">
              <button type="button" class="cs-btn primary" id="cfgSaveTitleMode" ${String(saving ? 'disabled' : '')}>${String(saving ? '<i class="fas fa-spinner fa-spin"></i> Saving...' : '<i class="fas fa-save"></i> Save Configuration')}</button>
              <span class="cs-note" id="cfgStatus"></span>
            </div>
          </div>
        `;
        const trayLabel=document.createElement('label');trayLabel.textContent='Default project tray ';
        const traySelect=document.createElement('select');traySelect.setAttribute('aria-label','Default project tray');
        for (const item of [{id:'off',label:'Off'},...(window.FirstMateProjectTrays?.definitions() || [])]) {const option=document.createElement('option');option.value=item.id;option.textContent=item.label;traySelect.append(option);}
        traySelect.value=config.default_project_tray;traySelect.onchange=()=>{config.default_project_tray=traySelect.value;};trayLabel.append(traySelect);
        paneConfiguration.querySelector('.cs-section').append(trayLabel);
        paneConfiguration.querySelectorAll('[data-title-mode]').forEach((button) => {
          button.addEventListener('click', () => {
            config.title_mode = button.dataset.titleMode || 'all_contacts';
            render(false);
          });
        });
        paneConfiguration.querySelectorAll('[data-celebrations-mode]').forEach((button) => {
          button.addEventListener('click', () => {
            config.celebrations_mode = button.dataset.celebrationsMode || 'on';
            window.PlatformCelebrations?.configure?.({ mode: config.celebrations_mode });
            render(false);
          });
        });
        $('#cfgTestSmallCelebration', paneConfiguration)?.addEventListener('click', () => window.PlatformCelebrations?.small?.({ force: true, text: 'Small celebration preview' }));
        $('#cfgTestLargeCelebration', paneConfiguration)?.addEventListener('click', () => window.PlatformCelebrations?.large?.({ force: true, text: 'Large celebration preview' }));
        $('#cfgSaveTitleMode', paneConfiguration)?.addEventListener('click', async () => {
          render(true);
          try {
            await window.PlatformAPI.branchModules.save(orgId, branchId, moduleId, config, { kind: 'branch_project_configuration', source: 'company_settings' });
            window.dispatchEvent(new CustomEvent('fm:project-config:updated', { detail: config }));
            window.PlatformCelebrations?.configure?.({ mode: config.celebrations_mode });
            render(false);
            const status = $('#cfgStatus', paneConfiguration);
            if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_47bbabb50774cf","Saved.") ?? "Saved.");
          } catch (e) {
            render(false);
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), e?.message || 'Could not save configuration.', false);
          }
        });
      };
      render(false);
    }
    async function renderTerminologySettings(){
      if (!paneTerminology) return;
      await window.PlatformTerminologyEditor.mount(paneTerminology,{orgId:currentOrgId(),branchId:currentBranchId(),onSaved:refreshSettingsTabLabels});
    }

    /* GP-603: Scheduling settings are lists of rows (label left, control right) under small group titles; extra
     * explanation sits in a ? tooltip. Shared by the Scheduling pane and its Confirmations tab. */
    const ssHelp = (text) => text ? `<span class="fm-ui-help" tabindex="0" data-fm-tooltip="${escapeHtml(text)}">?</span>` : '';
    const ssItem = (label, control, { tip = '', attrs = '', cls = '' } = {}) => `<div class="ss-item ${cls}" ${attrs}><div class="ss-label">${label}${ssHelp(tip)}</div><div class="ss-control">${control}</div></div>`;
    const ssStack = (label, control, { tip = '', attrs = '' } = {}) => `<div class="ss-item stack" ${attrs}><div class="ss-label">${label}${ssHelp(tip)}</div>${control}</div>`;
    const ssToggle = (inputAttrs, checked, label) => `<label class="li-switch"><input type="checkbox" ${inputAttrs} ${checked ? 'checked' : ''} aria-label="${label}"><span class="li-slider"></span></label>`;
    const ssSwitch = (label, inputAttrs, checked, options = {}) => ssItem(label, ssToggle(inputAttrs, checked, label), { ...options, cls:`ss-switch ${options.cls || ''}` });
    const ssGroup = (title, body, { tip = '', attrs = '' } = {}) => `<section class="ss-group" ${attrs}>${title ? `<h4 class="ss-group-title">${title}${ssHelp(tip)}</h4>` : ''}<div class="ss-list">${body}</div></section>`;
    const ssNumber = (attrs, value, { min = 0, max = '', step = 1 } = {}) => `<input class="ss-input" type="number" ${attrs} min="${min}" ${max === '' ? '' : `max="${max}"`} step="${step}" value="${escapeHtml(String(value))}">`;
    const ssUnit = (text) => `<span>${text}</span>`;
    const ssOptions = (options, selected) => options.map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('');
    const ssChip = (inputAttrs, checked, label) => `<label class="ss-chip"><input type="checkbox" ${inputAttrs} ${checked ? 'checked' : ''}>${label}</label>`;
    async function renderAppointmentConfirmations(pane, orgId, branchId){
      const host = pane?.querySelector('#csApptConfirmSection');
      const client = window.PlatformAPI?.appointments;
      if (!host) return;
      if (!client || !orgId) {
        host.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_c7c6ba872e708d","Appointment confirmations are unavailable.") ?? "Appointment confirmations are unavailable.")}</div>`;
        return;
      }
      let settings = null;
      try {
        settings = (await client.settings(orgId, branchId))?.settings || {};
      } catch (error) {
        host.innerHTML = `<div class="cs-note">${escapeHtml(error?.message || 'Could not load appointment confirmation settings.')}</div>`;
        return;
      }
      const schedule = settings.schedule || {};
      const channels = settings.channels || {};
      const messages = settings.messages || {};
      const visibility = settings.visibility || {};
      const mode = String(schedule.mode || 'morning_of');
      const modeOption = (value, label) => `<option value="${escapeHtml(value)}" ${mode === value ? 'selected' : ''}>${escapeHtml(label)}</option>`;
      const roles = await accessRoleOptions().catch(() => []);
      const selectedRoles = Array.isArray(visibility.role_ids) ? visibility.role_ids.map(String) : [];
      host.innerHTML = `
        ${ssGroup('', `
          ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_7c520eaafe9328","Ask customers to confirm") ?? "Ask customers to confirm"), 'id="csApptConfirmEnabled"', settings.enabled === true, { tip:(globalThis.PlatformLanguage?.text("settings","m_486425ef2adb72","Sent by email or text. Until the customer replies, the appointment has a dashed outline; a “yes” reply confirms it.") ?? "Sent by email or text. Until the customer replies, the appointment has a dashed outline; a “yes” reply confirms it.") })}
          ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_fef3ec6b3888d7","Required on new appointments") ?? "Required on new appointments"), 'id="csApptConfirmDefault"', settings.default_required === true, { tip:(globalThis.PlatformLanguage?.text("settings","m_a33e5c12b53122","Off: turned on per appointment or by a scope template.") ?? "Off: turned on per appointment or by a scope template.") })}
        `)}
        ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_c2fd65b5d5410b","Sending") ?? "Sending"), `
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_4f0fe781795ee3","Ask by") ?? "Ask by"), `<div class="ss-chips">${ssChip('id="csApptConfirmEmail"', channels.email !== false, (globalThis.PlatformLanguage?.htmlText("settings","m_5d2b9327181e33","Email") ?? "Email"))}${ssChip('id="csApptConfirmSms"', channels.sms !== false, (globalThis.PlatformLanguage?.htmlText("settings","m_def279b4381c15","Text message") ?? "Text message"))}${ssChip('id="csApptConfirmPortal"', settings.include_portal_link === true, (globalThis.PlatformLanguage?.htmlText("settings","m_63c3f2677bf233","Portal link") ?? "Portal link"))}</div>`)}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_c23a056552a09f","Send") ?? "Send"), `<select class="ss-input" id="csApptConfirmMode">${ssOptions([['morning_of', (globalThis.PlatformLanguage?.text("settings","m_5b80975cf50071","The morning of the appointment") ?? "The morning of the appointment")], ['time_of_day', (globalThis.PlatformLanguage?.text("settings","m_f0848798dba93f","At a set time on the day") ?? "At a set time on the day")], ['before_offset', (globalThis.PlatformLanguage?.text("settings","m_9b7ae8f7485462","A set amount of time before") ?? "A set amount of time before")], ['days_before', (globalThis.PlatformLanguage?.text("settings","m_f5641666ded948","A set number of days before") ?? "A set number of days before")]], mode)}</select>`)}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_3955ac79d2d28d","Days before") ?? "Days before"), ssNumber('id="csApptConfirmDaysValue"', Number(schedule.days_before) || 1, { max:30 }), { attrs:`id="csApptConfirmDays" ${mode === 'days_before' ? '' : 'hidden'}` })}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_3b546ab0f78697","At") ?? "At"), `<input class="ss-input" id="csApptConfirmTimeValue" type="time" value="${escapeHtml(String(schedule.time_of_day || '09:00'))}">`, { attrs:`id="csApptConfirmTime" ${mode === 'before_offset' ? 'hidden' : ''}` })}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_e9f168b05e36e6","Hours before") ?? "Hours before"), ssNumber('id="csApptConfirmOffsetValue"', (Number(schedule.offset_minutes) || 120) / 60, { min:0.25, step:0.25 }), { attrs:`id="csApptConfirmOffset" ${mode === 'before_offset' ? '' : 'hidden'}` })}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_9ae6508915c494","Stop waiting for a reply after") ?? "Stop waiting for a reply after"), ssNumber('id="csApptConfirmWindow"', Number(settings.response_window_hours) || 24, { min:1, max:168 }) + ssUnit((globalThis.PlatformLanguage?.htmlText("settings","m_1a3cef44302a0c","hours") ?? "hours")), { tip:(globalThis.PlatformLanguage?.text("settings","m_8ce429386b03ff","Or when the appointment starts, if sooner. A later reply does not confirm.") ?? "Or when the appointment starts, if sooner. A later reply does not confirm.") })}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_75b6f6539a463d","Confirm by") ?? "Confirm by"), ssNumber('id="csApptConfirmDeadline"', Number(settings.confirmation_deadline_minutes_before) || 0, { max:43200, step:15 }) + ssUnit((globalThis.PlatformLanguage?.htmlText("settings","m_54c76d62242c94","min before") ?? "min before")))}
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_95c03a22892876","If there is no confirmation") ?? "If there is no confirmation"), `<select class="ss-input" id="csApptConfirmNoResponse">${ssOptions([['keep_reserved', (globalThis.PlatformLanguage?.text("settings","m_e6aa85b40079af","Keep the appointment reserved") ?? "Keep the appointment reserved")], ['notify_staff', (globalThis.PlatformLanguage?.text("settings","m_82495552a30dff","Keep it and notify staff") ?? "Keep it and notify staff")], ['release_to_unscheduled', (globalThis.PlatformLanguage?.text("settings","m_557ff8764fd4e6","Release it back to unscheduled") ?? "Release it back to unscheduled")], ['cancel', (globalThis.PlatformLanguage?.text("settings","m_764f551d513ae6","Cancel the appointment") ?? "Cancel the appointment")]], settings.no_response_action || 'keep_reserved')}</select>`)}
        `)}
        ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_820b9cb136d6ed","Messages") ?? "Messages"), `
          <div class="ss-item stack" data-message-box><input type="hidden" id="csApptConfirmSmsText"><input type="hidden" id="csApptConfirmEmailSubject"><input type="hidden" id="csApptConfirmEmailBody"><div id="csApptConfirmMessage" data-settings-autosave="off"></div></div>
          <div class="ss-item stack" data-message-box><span>${(globalThis.PlatformLanguage?.htmlText("settings","on_my_way_text","“I’m on my way” text") ?? "“I’m on my way” text")}</span><input type="hidden" id="csApptOnMyWayText"><div id="csApptOnMyWayMessage" data-settings-autosave="off"></div></div>
        `)}
        ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_744709d066fbc1","Who sees confirmation status") ?? "Who sees confirmation status"), `
          ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_164a2749228801","Visible to") ?? "Visible to"), `<select class="ss-input" id="csApptConfirmVisibility">${ssOptions([['everyone', (globalThis.PlatformLanguage?.text("settings","m_b768683ff3624d","Everyone who can see the schedule") ?? "Everyone who can see the schedule")], ['permission', (globalThis.PlatformLanguage?.text("settings","m_42c77eddbd24a6","Only people with the permission") ?? "Only people with the permission")]], String(visibility.mode) === 'permission' ? 'permission' : 'everyone')}</select>`)}
          ${ssStack((globalThis.PlatformLanguage?.htmlText("settings","m_b4535c02b8d9b3","Always visible to these permission sets") ?? "Always visible to these permission sets"), `<div class="ss-chips">${roles.map((role) => ssChip(`data-appt-confirm-role="${escapeHtml(role.id)}"`, selectedRoles.includes(String(role.id)), escapeHtml(role.name))).join('')}</div>${roles.length ? '' : `<span class="ss-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_dd4bec4cdf5607","No permission sets found.") ?? "No permission sets found.")}</span>`}`, { attrs:`id="csApptConfirmRoles" ${String(visibility.mode) === 'permission' ? '' : 'hidden'}` })}
        `, { tip:(globalThis.PlatformLanguage?.text("settings","m_cca1943c447e71","Hidden from anyone without the “View Appointment Confirmation Status” permission: their appointments look normal.") ?? "Hidden from anyone without the “View Appointment Confirmation Status” permission: their appointments look normal.") })}
        <div class="ss-actions"><button class="cs-btn primary" id="csApptConfirmSave" type="button">${(globalThis.PlatformLanguage?.htmlText("settings","m_08de00f61b9fe1","Save Settings") ?? "Save Settings")}</button></div>
        <div class="cs-note" id="csApptConfirmStatus" role="status"></div>
      `;

      // The stored messages stay in these inputs, exactly; the message editor shows them and writes what the person changes.
      const smsText = host.querySelector('#csApptConfirmSmsText'), emailSubject = host.querySelector('#csApptConfirmEmailSubject'), emailBody = host.querySelector('#csApptConfirmEmailBody');
      const onMyWay = host.querySelector('#csApptOnMyWayText'); onMyWay.value = String(messages.on_my_way_text || '');
      smsText.value = String(messages.sms_text || ''); emailSubject.value = String(messages.email_subject || ''); emailBody.value = String(messages.email_body || '');
      Promise.resolve(window.FirstMateMessageEditor || window.FirstMateEmbeddableApps?.need('FirstMateMessageEditor')).then((library) => {
        if (!smsText.isConnected) return;
        const portal = host.querySelector('#csApptConfirmPortal');
        const message = library.mount(host.querySelector('#csApptConfirmMessage'), {
          ...library.places.confirmation({ portal:() => portal?.checked === true }),
          channels:['sms', 'email'], fields:{ sms:{ body:smsText }, email:{ subject:emailSubject, body:emailBody } }
        });
        portal?.addEventListener('change', () => message.refresh());
        library.mount(host.querySelector('#csApptOnMyWayMessage'), { ...library.places.onMyWay(), channels:['sms'], fields:{ body:onMyWay } });
      }).catch(() => showToast(window.PlatformLanguage?.text?.('message-editor', 'load_failed', 'The message could not be opened. Try again.') ?? 'The message could not be opened. Try again.', '', false));

      const syncModeRows = () => {
        const value = host.querySelector('#csApptConfirmMode')?.value || 'morning_of';
        host.querySelector('#csApptConfirmDays')?.toggleAttribute('hidden', value !== 'days_before');
        host.querySelector('#csApptConfirmTime')?.toggleAttribute('hidden', value === 'before_offset');
        host.querySelector('#csApptConfirmOffset')?.toggleAttribute('hidden', value !== 'before_offset');
      };
      host.querySelector('#csApptConfirmMode')?.addEventListener('change', syncModeRows);
      host.querySelector('#csApptConfirmVisibility')?.addEventListener('change', (event) => {
        host.querySelector('#csApptConfirmRoles')?.toggleAttribute('hidden', event.target.value !== 'permission');
      });
      host.querySelector('#csApptConfirmSave')?.addEventListener('click', async () => {
        const status = host.querySelector('#csApptConfirmStatus');
        const value = host.querySelector('#csApptConfirmMode')?.value || 'morning_of';
        const payload = {
          enabled: host.querySelector('#csApptConfirmEnabled')?.checked === true,
          default_required: host.querySelector('#csApptConfirmDefault')?.checked === true,
          channels: {
            email: host.querySelector('#csApptConfirmEmail')?.checked === true,
            sms: host.querySelector('#csApptConfirmSms')?.checked === true
          },
          include_portal_link: host.querySelector('#csApptConfirmPortal')?.checked === true,
          response_window_hours: Number(host.querySelector('#csApptConfirmWindow')?.value) || 24,
          confirmation_deadline_minutes_before: Number(host.querySelector('#csApptConfirmDeadline')?.value) || 0,
          no_response_action: host.querySelector('#csApptConfirmNoResponse')?.value || 'keep_reserved',
          schedule: {
            mode: value,
            time_of_day: host.querySelector('#csApptConfirmTimeValue')?.value || '09:00',
            days_before: Number(host.querySelector('#csApptConfirmDaysValue')?.value) || 0,
            offset_minutes: Math.round((Number(host.querySelector('#csApptConfirmOffsetValue')?.value) || 2) * 60)
          },
          messages: {
            sms_text: host.querySelector('#csApptConfirmSmsText')?.value || '',
            on_my_way_text: host.querySelector('#csApptOnMyWayText')?.value || '',
            email_subject: host.querySelector('#csApptConfirmEmailSubject')?.value || '',
            email_body: host.querySelector('#csApptConfirmEmailBody')?.value || ''
          },
          visibility: {
            mode: host.querySelector('#csApptConfirmVisibility')?.value || 'everyone',
            role_ids: Array.from(host.querySelectorAll('[data-appt-confirm-role]:checked')).map((input) => input.dataset.apptConfirmRole)
          }
        };
        // Autosave shows Saving and Saved; the line under the tab only carries an error.
        if (status) status.textContent = '';
        try {
          const saved = await client.saveSettings(orgId, branchId, payload);
          window.PlatformScheduling?.setConfirmationSettings?.(saved?.settings || payload);
          document.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
        } catch (error) {
          if (status) status.textContent = error?.message || 'Could not save appointment confirmation settings.';
        }
      });
    }

    /* Permission sets, for the confirmation-visibility role picker. */
    async function accessRoleOptions(){
      const orgId = String(window.__APP?.userOrgId || '').trim();
      if (!orgId || !window.PlatformAPI?.workforce?.accessRoles) return [];
      const result = await window.PlatformAPI.workforce.accessRoles(orgId);
      const roles = Array.isArray(result?.roles) ? result.roles : Array.isArray(result) ? result : [];
      return roles.map((role) => ({ id: String(role?.id || ''), name: String(role?.name || role?.label || role?.id || '') }))
        .filter((role) => role.id);
    }

    async function renderSchedulingSettings(){
      if (!paneScheduling) return;
      // GP-603: the pane is tabs of setting lists (label left, control right), drawn with the colour-scheme tokens.
      injectCSS('company_scheduling_settings', `
        #csPaneScheduling{--ss-line:var(--fm-border,#e4e7ec)}
        #csPaneScheduling .ss-view{display:grid;gap:20px;max-width:880px}
        #csPaneScheduling .ss-view[hidden]{display:none}
        #csPaneScheduling .ss-group{display:grid;gap:8px;margin:0}
        #csPaneScheduling .ss-group-title{display:flex;align-items:center;gap:6px;margin:0 2px;color:var(--fm-text,#101828);font-size:13px;font-weight:800;line-height:1.3}
        #csPaneScheduling .ss-list{display:grid;border:1px solid var(--ss-line);border-radius:12px;background:var(--fm-surface,#fff);overflow:hidden}
        #csPaneScheduling .ss-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 16px;min-height:50px;padding:9px 14px;border-top:1px solid var(--ss-line);box-sizing:border-box}
        #csPaneScheduling .ss-item:first-child{border-top:0}
        #csPaneScheduling .ss-item[hidden]{display:none}
        #csPaneScheduling .ss-item.stack{grid-template-columns:minmax(0,1fr);align-items:stretch;padding:12px 14px}
        #csPaneScheduling .ss-label{display:flex;align-items:center;gap:6px;min-width:0;color:var(--fm-text-2,#344054);font-size:13px;font-weight:650;line-height:1.35}
        #csPaneScheduling .ss-control{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:0;color:var(--fm-text-3,#667085);font-size:12px;font-weight:650}
        #csPaneScheduling .ss-input{box-sizing:border-box;height:36px;width:96px;max-width:100%;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:0 10px;color:var(--fm-text,#101828);font:600 13px/1.2 inherit;outline:none}
        #csPaneScheduling select.ss-input{width:290px;padding-right:28px}
        #csPaneScheduling #csApptConfirmSection{display:grid;gap:20px}
        #csPaneScheduling input[type=time].ss-input{width:120px}
        #csPaneScheduling textarea.ss-input{width:100%;height:auto;min-height:64px;padding:9px 10px;line-height:1.45;resize:vertical}
        #csPaneScheduling .ss-item.stack .ss-input:not(textarea){width:100%}
        #csPaneScheduling .ss-input:focus{border-color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(217,48,37,.10))}
        #csPaneScheduling .ss-input:disabled{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-4,#98a2b3)}
        #csPaneScheduling .ss-chips{display:flex;flex-wrap:wrap;gap:6px}
        #csPaneScheduling .ss-chips:empty{display:none}
        #csPaneScheduling .ss-chip{display:inline-flex;align-items:center;gap:6px;min-height:30px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);padding:4px 11px 4px 8px;color:var(--fm-text-2,#344054);font-size:12px;font-weight:600;cursor:pointer;box-sizing:border-box}
        #csPaneScheduling .ss-chip input{width:14px;height:14px;margin:0;accent-color:var(--primary,#d93025)}
        #csPaneScheduling .ss-sub{display:grid;gap:8px;padding-top:4px}
        #csPaneScheduling .ss-sub-label{color:var(--fm-text-3,#667085);font-size:12px;font-weight:650}
        #csPaneScheduling .ss-empty{color:var(--fm-text-4,#98a2b3);font-size:12px;font-weight:600}
        #csPaneScheduling .ss-days{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:4px}
        #csPaneScheduling .ss-days .li-day-button{min-width:44px;height:32px;padding:0 9px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font-size:12px;font-weight:700}
        #csPaneScheduling .ss-days .li-day-button.active{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
        #csPaneScheduling .li-day-specific{margin:0;padding:4px 14px 12px;border:0;border-radius:0;background:transparent}
        #csPaneScheduling .li-day-row{grid-template-columns:minmax(90px,1fr) 120px 120px;gap:8px}
        #csPaneScheduling .li-day-row-title{color:var(--fm-text-2,#344054);font-size:12px;font-weight:650}
        #csPaneScheduling .li-switch{flex:0 0 auto;width:40px;height:24px}
        #csPaneScheduling .li-slider{background:var(--fm-border-strong,#d0d5dd)}
        #csPaneScheduling .li-switch input:checked+.li-slider{background:var(--primary,#d93025)}
        #csPaneScheduling .li-slider:before{width:18px;height:18px;background:#fff}
        #csPaneScheduling .li-switch input:checked+.li-slider:before{transform:translateX(16px)}
        #csPaneScheduling .li-switch input:focus-visible+.li-slider{box-shadow:0 0 0 3px var(--fm-brand-soft,rgba(217,48,37,.12))}
        #csPaneScheduling .ss-resource{display:grid;grid-template-columns:minmax(0,1fr) 240px 130px;align-items:center;gap:8px 12px}
        #csPaneScheduling .ss-resource-head{color:var(--fm-text-3,#667085);font-size:11px;font-weight:700;min-height:0;padding-top:8px;padding-bottom:8px;background:var(--fm-surface-2,#f8fafc)}
        #csPaneScheduling .ss-resource select.ss-input{width:100%}
        #csPaneScheduling [data-travel-off] [data-ss-travel-detail]{display:none}
        #csPaneScheduling .ss-policy-head{grid-template-columns:minmax(0,1fr) auto;background:var(--fm-surface-2,#f8fafc)}
        #csPaneScheduling .ss-policy-head .ss-label{color:var(--fm-text,#101828);font-weight:750}
        #csPaneScheduling .ss-policy-rule[data-off] .ss-sub{display:none}
        #csPaneScheduling .ss-rule-head{display:flex;align-items:center;justify-content:space-between;gap:16px}
        #csPaneScheduling .ss-heading{margin-top:4px;font-size:15px}
        #csPaneScheduling .ss-list>.li-day-specific{border-top:1px solid var(--ss-line)}
        #csPaneScheduling .ss-actions{display:none}
        #csPaneScheduling .fm-ap-admin>h3{display:none}
        @media(max-width:760px){
          #csPaneScheduling .ss-item:not(.ss-switch){grid-template-columns:minmax(0,1fr)}
          #csPaneScheduling .ss-control{justify-content:flex-start;flex-wrap:wrap}
          #csPaneScheduling select.ss-input{width:100%}
          #csPaneScheduling .ss-days{justify-content:flex-start}
          #csPaneScheduling .ss-resource{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
          #csPaneScheduling .ss-resource>:first-child{grid-column:1/-1}
          #csPaneScheduling .ss-resource-head{display:none}
          #csPaneScheduling .li-day-row{grid-template-columns:minmax(70px,.7fr) minmax(0,1fr) minmax(0,1fr)}
        }
      `);
      const orgId = String(window.__APP?.userOrgId || '').trim();
      const branchId = String(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default').trim() || 'default';
      const dayLabels = [
        ['0', 'Sunday'],
        ['1', 'Monday'],
        ['2', 'Tuesday'],
        ['3', 'Wednesday'],
        ['4', 'Thursday'],
        ['5', 'Friday'],
        ['6', 'Saturday']
      ];
      const arrayOrDefault = (value, fallback) => Array.isArray(value) && value.length ? value : fallback;
      const normalizeTime = (value, fallback) => {
        const text = String(value || '').trim();
        return /^\d{2}:\d{2}$/.test(text) ? text : fallback;
      };
      const schedulingDefaultsFromConfig = (config) => {
        const current = config?.scheduling || {};
        const eventType = current.event_types?.sales_appointment || config?.event_types?.sales_appointment || {};
        const availability = current.availability || config?.availability || {};
        return {
          duration: Math.max(15, Number(eventType.duration_minutes || availability.sales_appointment_duration_minutes || 60) || 60),
          slot: Math.max(5, Number(eventType.slot_minutes || availability.sales_appointment_slot_minutes || 30) || 30),
          buffer: Math.max(0, Number(eventType.buffer_minutes || availability.sales_appointment_buffer_minutes || 30) || 30)
        };
      };
      const schedulingAvailabilityFromConfig = (config) => {
        const current = config?.scheduling || {};
        const availability = current.availability || config?.availability || {};
        const globalStart = normalizeTime(availability.sales_appointment_start_time, '09:00');
        const globalEnd = normalizeTime(availability.sales_appointment_end_time, '17:00');
        const workingHours = Array.isArray(availability.working_hours) ? availability.working_hours : [];
        const perDay = {};
        dayLabels.forEach(([value]) => {
          const day = Number(value);
          const hit = workingHours.find((entry) => Array.isArray(entry?.days) && entry.days.map(Number).includes(day));
          perDay[day] = {
            enabled: !!hit,
            start: normalizeTime(hit?.start || hit?.start_time, globalStart),
            end: normalizeTime(hit?.end || hit?.end_time, globalEnd)
          };
        });
        const activeDays = Object.entries(perDay).filter(([, entry]) => entry.enabled).map(([day]) => Number(day));
        return {
          start: globalStart,
          end: globalEnd,
          activeDays: activeDays.length ? activeDays : [1, 2, 3, 4, 5],
          perDay,
          useDaySpecificHours: availability.use_day_specific_hours === true || workingHours.some((entry) => Array.isArray(entry?.days) && entry.days.length === 1 && (normalizeTime(entry.start || entry.start_time, globalStart) !== globalStart || normalizeTime(entry.end || entry.end_time, globalEnd) !== globalEnd)),
          applyLimitsToInternalUsers: availability.apply_limits_to_internal_users === true
        };
      };
      let schedulingConfig = null;
      let assigneeOverlaps = {};
      const assigneeSchedulingPath = () => `/organizations/${encodeURIComponent(orgId)}/assignee-scheduling`;
      const loadAssigneeOverlaps = async () => {
        const result = await window.PlatformAPI.request(assigneeSchedulingPath());
        return Object.fromEntries((Array.isArray(result?.settings) ? result.settings : []).map((setting) => [`${setting?.assignee?.type}:${setting?.assignee?.id}`, setting?.overlap]));
      };
      paneScheduling.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_fd55191ada1023","Loading scheduling settings...") ?? "Loading scheduling settings...")}</div>`;
      try {
        if (!orgId || !window.PlatformScheduling?.loadBranchConfig || !window.PlatformAPI?.branchModules?.save) throw new Error('Scheduling API is unavailable.');
        [schedulingConfig, assigneeOverlaps] = await Promise.all([
          window.PlatformScheduling.loadBranchConfig(orgId, branchId),
          loadAssigneeOverlaps(),
          loadWorkforceContext()
        ]);
      } catch (e) {
        paneScheduling.innerHTML = `<div class="cs-note">${escapeHtml(e?.message || 'Could not load scheduling settings.')}</div>`;
        return;
      }
      const saveSchedulingWindow = async ({ start, end, days = [1, 2, 3, 4, 5], duration = 60, slot = 30, buffer = 30, useDaySpecificHours = false, perDay = {}, applyLimitsToInternalUsers = false, eventPolicies = {}, selfService = null, travel = null, redundancy = null, resourceAvailability = null, assigneeOverlap = null } = {}) => {
        const current = schedulingConfig?.scheduling || {};
        const safeDays = (Array.isArray(days) ? days : []).map(Number).filter((day) => day >= 0 && day <= 6);
        const selectedDays = safeDays.length ? safeDays : [1, 2, 3, 4, 5];
        const workingHours = useDaySpecificHours
          ? selectedDays.map((day) => ({ days: [day], start: normalizeTime(perDay[day]?.start, start), end: normalizeTime(perDay[day]?.end, end) }))
          : [{ days: selectedDays, start, end }];
        const currentSalesEvent = (current.event_types || {}).sales_appointment || {};
        const eventTypes = {
          ...(current.event_types || {}),
          sales_appointment: {
            ...currentSalesEvent,
            id: 'sales_appointment',
            required_role_ids: arrayOrDefault(currentSalesEvent.required_role_ids, ['sales_appointments']),
            allowed_role_ids: arrayOrDefault(currentSalesEvent.allowed_role_ids, ['sales_appointments']),
            role_ids: arrayOrDefault(currentSalesEvent.role_ids, ['sales_appointments']),
            duration_minutes: Math.max(15, Number(duration) || 60),
            slot_minutes: Math.max(5, Number(slot) || 30),
            buffer_minutes: Math.max(0, Number(buffer) || 30),
            allow_unassigned: true,
            color: currentSalesEvent.color || '#2563eb',
            status: currentSalesEvent.status || 'active'
          }
        };
        Object.entries(eventPolicies).forEach(([eventTypeId, assignmentPolicy]) => {
          eventTypes[eventTypeId] = {
            ...(eventTypes[eventTypeId] || { id:eventTypeId, status:'active', allow_unassigned:true }),
            assignment_policy:assignmentPolicy,
            allow_unassigned:assignmentPolicy?.allow_unassigned !== false
          };
        });
        const availability = {
          ...(current.availability || {}),
          sales_appointment_start_time: normalizeTime(start, '09:00'),
          sales_appointment_end_time: normalizeTime(end, '17:00'),
          sales_appointment_duration_minutes: Math.max(15, Number(duration) || 60),
          sales_appointment_slot_minutes: Math.max(5, Number(slot) || 30),
          sales_appointment_buffer_minutes: Math.max(0, Number(buffer) || 30),
          apply_limits_to_internal_users: !!applyLimitsToInternalUsers,
          use_day_specific_hours: !!useDaySpecificHours,
          working_hours: workingHours
        };
        const next = {
          ...current,
          event_types: eventTypes,
          availability,
          ...(selfService ? { self_service:selfService } : {}),
          ...(travel ? { travel } : {}),
          ...(redundancy ? { redundancy } : {}),
          ...(resourceAvailability ? { resource_availability:resourceAvailability } : {}),
          ...(assigneeOverlap ? { assignee_overlap:assigneeOverlap } : {})
        };
        await window.PlatformAPI.branchModules.save(orgId, branchId, 'scheduling', next, { kind: 'branch_scheduling', source: 'company_settings' });
        schedulingConfig = window.PlatformScheduling?.refreshBranchConfig
          ? await window.PlatformScheduling.refreshBranchConfig(orgId, branchId)
          : { ...(schedulingConfig || {}), scheduling: next, availability };
        window.dispatchEvent(new CustomEvent('fm:dashboard:refresh'));
        window.dispatchEvent(new CustomEvent('fm:calendar:refresh'));
      };
      const schedulingPolicyCatalog = () => {
        const scheduling = schedulingConfig?.scheduling || {};
        return {
          roles:workforceUniqueIds([
            ...workforceArray(scheduling.roles).map((role) => workforceText(role.id, role)),
            ...workforceUi.accessRoles.map((role) => workforceText(role.id))
          ]).map((id) => ({ id, name:workforceText(schedulingConfig?.mappings?.labels?.roles?.[id], workforceUi.accessRoles.find((role) => workforceText(role.id) === id)?.name, id.replace(/_/g, ' ')) })),
          kinds:workforceArray(workforceUi.configuration.resource_group_kinds).filter((kind) => kind.status !== 'archived' && workforceText(kind.id)),
          tags:workforceArray(workforceUi.configuration.assignment_tags).filter((tag) => tag.status !== 'archived' && workforceText(tag.id)),
          people:workforceUi.allUsers.filter((user) => user.status !== 'disabled' && !user.disabled && workforceText(user.id)),
          groups:workforceUi.resourceGroups.filter((group) => group.status !== 'archived' && !group.archived_at && workforceText(group.id))
        };
      };
      const eventAssignmentPolicyHtml = (eventTypeId, eventType) => {
        const Scheduling = window.PlatformScheduling;
        const policy = Scheduling.assignmentPolicyForEventType(eventType, eventTypeId);
        const catalog = schedulingPolicyCatalog();
        const userRule = policy.rules.find((rule) => rule.subject_types.includes('organization_user')) || {};
        const groupRule = policy.rules.find((rule) => rule.subject_types.includes('resource_group')) || {};
        const connectionRule = policy.rules.find((rule) => rule.subject_types.includes('organization_connection')) || {};
        const checked = (values, id) => workforceArray(values).includes(id);
        const chips = (items, attr, values, idOf, nameOf) => `<div class="ss-chips">${items.map((entry) => ssChip(`${attr}="${escapeHtml(idOf(entry))}"`, checked(values, idOf(entry)), escapeHtml(nameOf(entry)))).join('')}</div>`;
        const sub = (label, body, tip = '') => body.includes('ss-chip') ? `<div class="ss-sub"><div class="ss-sub-label">${label}${ssHelp(tip)}</div>${body}</div>` : '';
        const rule = (subject, label, on, body) => `<div class="ss-item stack ss-policy-rule" ${on ? '' : 'data-off'}><div class="ss-rule-head"><div class="ss-label">${label}</div>${ssToggle(`data-policy-subject="${subject}"`, on, label)}</div>${body}</div>`;
        const label = eventType.label || schedulingConfig?.mappings?.labels?.event_types?.[eventTypeId] || eventTypeId.replace(/_/g, ' ');
        return ssGroup(escapeHtml(label), `
          ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_66b1ef4e87965d","Can be left unassigned") ?? "Can be left unassigned"), 'data-policy-unassigned', policy.allow_unassigned)}
          ${rule('organization_user', (globalThis.PlatformLanguage?.htmlText("settings","m_57420a03b49adf","People") ?? "People"), Object.keys(userRule).length > 0, `
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_290e094a10f572","Specific people") ?? "Specific people"), chips(catalog.people, 'data-policy-user-id', userRule.subject_ids, (person) => workforceText(person.id), (person) => person.name || person.email || person.id), (globalThis.PlatformLanguage?.text("settings","m_476dabd6235bb9","None chosen: anyone who matches.") ?? "None chosen: anyone who matches."))}
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_0728ce1a29afca","Roles") ?? "Roles"), chips(catalog.roles, 'data-policy-user-role', userRule.role_ids, (role) => role.id, (role) => role.name))}
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_93bbf3abaef1f7","Required tags") ?? "Required tags"), chips(catalog.tags, 'data-policy-user-tag', userRule.assignment_tag_ids, (tag) => workforceText(tag.id), (tag) => tag.name || tag.id))}
          `)}
          ${rule('resource_group', (globalThis.PlatformLanguage?.htmlText("settings","m_e9553ede45852e","Groups") ?? "Groups"), Object.keys(groupRule).length > 0, `
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_ab2e723890c3e6","Specific groups") ?? "Specific groups"), chips(catalog.groups, 'data-policy-group-id', groupRule.subject_ids, (group) => workforceText(group.id), (group) => group.name || group.id), (globalThis.PlatformLanguage?.text("settings","m_b5e704d63d3503","None chosen: any group that matches.") ?? "None chosen: any group that matches."))}
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_311e854aa4fd0f","Kinds") ?? "Kinds"), chips(catalog.kinds, 'data-policy-group-kind', groupRule.group_kind_ids, (kind) => workforceText(kind.id), (kind) => kind.name || kind.id))}
            ${sub((globalThis.PlatformLanguage?.htmlText("settings","m_93bbf3abaef1f7","Required tags") ?? "Required tags"), chips(catalog.tags, 'data-policy-group-tag', groupRule.assignment_tag_ids, (tag) => workforceText(tag.id), (tag) => tag.name || tag.id))}
          `)}
          ${rule('organization_connection', (globalThis.PlatformLanguage?.htmlText("settings","m_014a2f4dee059e","Outside companies") ?? "Outside companies"), Object.keys(connectionRule).length > 0, '')}
        `, { attrs:`data-event-assignment-policy="${escapeHtml(eventTypeId)}"` });
      };
      const collectEventAssignmentPolicies = () => Object.fromEntries(Array.from(paneScheduling.querySelectorAll('[data-event-assignment-policy]')).map((card) => {
        const eventTypeId = card.dataset.eventAssignmentPolicy;
        const rules = [];
        if (card.querySelector('[data-policy-subject="organization_user"]')?.checked) rules.push({
          id:'people',
          subject_types:['organization_user'],
          subject_ids:Array.from(card.querySelectorAll('[data-policy-user-id]:checked')).map((input) => input.dataset.policyUserId),
          role_ids:Array.from(card.querySelectorAll('[data-policy-user-role]:checked')).map((input) => input.dataset.policyUserRole),
          assignment_tag_ids:Array.from(card.querySelectorAll('[data-policy-user-tag]:checked')).map((input) => input.dataset.policyUserTag),
          tag_match:'all'
        });
        if (card.querySelector('[data-policy-subject="resource_group"]')?.checked) rules.push({
          id:'groups',
          subject_types:['resource_group'],
          subject_ids:Array.from(card.querySelectorAll('[data-policy-group-id]:checked')).map((input) => input.dataset.policyGroupId),
          group_kind_ids:Array.from(card.querySelectorAll('[data-policy-group-kind]:checked')).map((input) => input.dataset.policyGroupKind),
          assignment_tag_ids:Array.from(card.querySelectorAll('[data-policy-group-tag]:checked')).map((input) => input.dataset.policyGroupTag),
          tag_match:'all'
        });
        if (card.querySelector('[data-policy-subject="organization_connection"]')?.checked) rules.push({ id:'connections', subject_types:['organization_connection'] });
        return [eventTypeId, { schema_version:1, mode:'any', allow_unassigned:card.querySelector('[data-policy-unassigned]')?.checked === true, rules }];
      }));
      const schedulingViews = [
        ['types', (globalThis.PlatformLanguage?.text("settings","m_4b99865b7d9e8d","Appointment types") ?? "Appointment types")],
        ['availability', (globalThis.PlatformLanguage?.text("settings","m_7038e8ca9d2705","Availability") ?? "Availability")],
        ['confirmations', (globalThis.PlatformLanguage?.text("settings","m_382b47269c41f8","Confirmations") ?? "Confirmations")],
        ['rescheduling', (globalThis.PlatformLanguage?.text("settings","m_ef4663a8a9c325","Rescheduling") ?? "Rescheduling")],
        ['assignment', (globalThis.PlatformLanguage?.text("settings","m_a4873ee268e55f","Assignment") ?? "Assignment")]
      ];
      const showSchedulingView = (view, options = {}) => {
        const next = schedulingViews.some(([id]) => id === view) ? view : 'types';
        viewState.schedulingView = next;
        paneScheduling.querySelectorAll('[data-settings-subtab^="scheduling:"]').forEach((button) => {
          const selected = button.dataset.settingsSubtabValue === next;
          button.classList.toggle('active', selected);
          button.setAttribute('aria-selected', String(selected));
        });
        paneScheduling.querySelectorAll('[data-sched-pane]').forEach((pane) => { pane.hidden = pane.dataset.schedPane !== next; });
        if (options.route && !window.Portal?.navigation?.applying) {
          try { writeSettingsRoute({ sub:'scheduling', settingsView:next === 'types' ? '' : next, settingsEntity:'' }, { history:'push', source:'scheduling-view', ownedKeys:['settingsView', 'settingsEntity'] }); } catch (_) {}
        }
      };
      const render = () => {
        const schedule = schedulingAvailabilityFromConfig(schedulingConfig);
        const defaults = schedulingDefaultsFromConfig(schedulingConfig);
        const currentScheduling = schedulingConfig?.scheduling || {};
        const selfService = currentScheduling.self_service || {};
        const selfPolicy = selfService.default_policy || {};
        const selfMessages = selfPolicy.messages || {};
        const travelPolicy = currentScheduling.travel || {};
        const redundancyPolicy = currentScheduling.redundancy || {};
        const resourceAvailability = currentScheduling.resource_availability || {};
        const assigneeOverlap = ['block', 'allow'].includes(currentScheduling.assignee_overlap) ? currentScheduling.assignee_overlap : 'warn';
        const overlapOptions = (selected, inherit = false) => ssOptions([...(inherit ? [['inherit', (globalThis.PlatformLanguage?.text("settings","m_76f7547e34fdf0","Same as the organization") ?? "Same as the organization")]] : []), ['warn', (globalThis.PlatformLanguage?.text("settings","m_1aabbb51f46114","Warn and save") ?? "Warn and save")], ['block', (globalThis.PlatformLanguage?.text("settings","m_551063cf75e657","Block the save") ?? "Block the save")], ['allow', (globalThis.PlatformLanguage?.text("settings","m_220fd0c514d2d3","Allow without a warning") ?? "Allow without a warning")]], selected);
        const portalFeature = window.Portal?.can?.('scheduling.customer_rescheduling') === true;
        const guidedFeature = window.Portal?.can?.('scheduling.automated_rescheduling') === true;
        const resourceFeature = window.Portal?.can?.('scheduling.resource_availability') === true;
        const agentFeature = window.Portal?.can?.('scheduling.agent_availability') === true;
        const travelFeature = window.Portal?.can?.('scheduling.travel_time') === true;
        const resourceRows = workforceArray(workforceUi.resourceGroups).map((group) => {
          const id = workforceText(group.id, group.resource_id);
          const key = `resource_group:${id}`;
          return { id, key, name:workforceText(group.name, group.label, id), rule:workforceObject(resourceAvailability[key]) };
        }).filter((row) => row.id);
        const minutes = (globalThis.PlatformLanguage?.htmlText("settings","m_75670ff67d20f0","min") ?? "min");
        const saveButton = (view) => `<div class="ss-actions"><button class="cs-btn primary" data-sched-save="${view}" type="button">${(globalThis.PlatformLanguage?.htmlText("settings","m_08de00f61b9fe1","Save Settings") ?? "Save Settings")}</button></div>`;
        const initialView = viewState.schedulingView || readSettingsRoute().settingsView || 'types';
        const copy = (key, label, fallback) => ssStack(label, `<textarea class="ss-input" data-ss-copy="${key}" rows="2" placeholder="${escapeHtml(fallback)}">${escapeHtml(selfMessages[key] || '')}</textarea>`);
        paneScheduling.innerHTML = `
          <nav class="fm-settings-subtabs" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_4ce4f23ee4a39d","Scheduling settings") ?? "Scheduling settings")}" data-settings-subtabs="scheduling">${schedulingViews.map(([id, label]) => `<button type="button" class="fm-settings-subtab" role="tab" aria-selected="false" data-settings-subtab="scheduling:${id}" data-settings-subtab-value="${id}"><span>${escapeHtml(label)}</span></button>`).join('')}</nav>
          <div class="ss-view" data-sched-pane="types" hidden><div data-sched-presets data-settings-autosave="off"></div></div>
          <div class="ss-view" data-sched-pane="availability" hidden>
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_17bb11ec04c41f","Appointments") ?? "Appointments"), `
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_c0d9f0d92e83ad","Length") ?? "Length"), ssNumber('id="liSalesDuration"', defaults.duration, { min:15, step:15 }) + ssUnit(minutes))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_328d8d5a919ce6","Start times every") ?? "Start times every"), ssNumber('id="liSalesSlot"', defaults.slot, { min:5, step:5 }) + ssUnit(minutes))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_34fcc4fed5a728","Time between appointments") ?? "Time between appointments"), ssNumber('id="liSalesBuffer"', defaults.buffer, { min:0, step:5 }) + ssUnit(minutes), { tip:(globalThis.PlatformLanguage?.text("settings","m_8cc4d90b9210af","Travel or setup time kept free around each salesperson's appointments.") ?? "Travel or setup time kept free around each salesperson's appointments.") })}
            `)}
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_5cb10fcf024aeb","Hours") ?? "Hours"), `
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_d674899969da48","Days") ?? "Days"), `<div class="ss-days">${dayLabels.map(([value, label]) => `<button type="button" class="li-day-button ${schedule.activeDays.includes(Number(value)) ? 'active' : ''}" data-li-day="${value}" aria-label="${escapeHtml(label)}">${escapeHtml(label.slice(0, 3))}</button>`).join('')}</div>`)}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_fe271c67ca7dc1","Appointments start between") ?? "Appointments start between"), `<input class="ss-input" id="liSalesStart" type="time" value="${escapeHtml(schedule.start || '09:00')}"><span>–</span><input class="ss-input" id="liSalesEnd" type="time" value="${escapeHtml(schedule.end || '17:00')}">`)}
              ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_6597a9a806729d","Different hours by day") ?? "Different hours by day"), 'id="liUseDaySpecificHours"', schedule.useDaySpecificHours)}
              <div class="li-day-specific ${schedule.useDaySpecificHours ? 'active' : ''}" id="liDaySpecificHours">
                ${dayLabels.map(([value, label]) => {
                  const day = Number(value);
                  const active = schedule.activeDays.includes(day);
                  const dayData = schedule.perDay[day] || { start: schedule.start, end: schedule.end };
                  return `<div class="li-day-row ${active ? '' : 'disabled'}" data-li-day-row="${value}">
                    <div class="li-day-row-title">${escapeHtml(label)}</div>
                    <input class="ss-input" type="time" data-li-day-start="${value}" value="${escapeHtml(dayData.start || schedule.start || '09:00')}" ${active ? '' : 'disabled'}>
                    <input class="ss-input" type="time" data-li-day-end="${value}" value="${escapeHtml(dayData.end || schedule.end || '17:00')}" ${active ? '' : 'disabled'}>
                  </div>`;
                }).join('')}
              </div>
              ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_609258b7fa367b","Apply to staff bookings") ?? "Apply to staff bookings"), 'id="liApplyInternalLimits"', schedule.applyLimitsToInternalUsers, { tip:(globalThis.PlatformLanguage?.text("settings","m_4c9c30570cb248","Off: your team can book outside these hours.") ?? "Off: your team can book outside these hours.") })}
            `)}
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_e7335dc464c357","Capacity") ?? "Capacity"), `
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_d1658c9d0b9f74","Capacity reserve") ?? "Capacity reserve"), ssNumber('data-ss-reserve', Number(redundancyPolicy.reserve_count || 0), { max:20 }), { tip:(globalThis.PlatformLanguage?.text("settings","m_28080d944e1c94","Openings held back from the times offered online.") ?? "Openings held back from the times offered online.") })}
              ${travelFeature ? `
                ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_877a9ab4404faf","Travel time") ?? "Travel time"), 'data-ss-travel', travelPolicy.enabled === true, { tip:(globalThis.PlatformLanguage?.text("settings","m_d66e10ee09798f","Keeps the drive before and after each assigned appointment free.") ?? "Keeps the drive before and after each assigned appointment free.") })}
                ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_04bc5b10bbb52c","Average speed") ?? "Average speed"), ssNumber('data-ss-speed', Number(travelPolicy.average_speed_mph || 28), { min:5, max:80 }) + ssUnit((globalThis.PlatformLanguage?.htmlText("settings","m_51af2cfbee70f0","mph") ?? "mph")), { attrs:'data-ss-travel-detail' })}
                ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_d9f78e5082b671","Road multiplier") ?? "Road multiplier"), ssNumber('data-ss-multiplier', Number(travelPolicy.multiplier || 1.25), { min:1, max:3, step:0.05 }) + ssUnit('×'), { tip:(globalThis.PlatformLanguage?.text("settings","m_6337c94981384b","Straight-line distance times this is the road distance.") ?? "Straight-line distance times this is the road distance."), attrs:'data-ss-travel-detail' })}
              ` : ''}
            `, { attrs:`data-ss-capacity ${travelPolicy.enabled === true ? '' : 'data-travel-off'}` })}
            ${saveButton('availability')}
          </div>
          <div class="ss-view" data-sched-pane="confirmations" hidden><div id="csApptConfirmSection"><div class="ss-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf106559e52254","Loading...") ?? "Loading...")}</div></div></div>
          <div class="ss-view" data-sched-pane="rescheduling" hidden>
            ${ssGroup('', ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_7737cd2ccadcb4","Customers can reschedule online") ?? "Customers can reschedule online"), 'data-ss-enabled', selfService.enabled === true))}
            ${portalFeature || guidedFeature || agentFeature ? ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_d789fd40d98e7f","Where") ?? "Where"), `
              ${portalFeature ? ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_46ba04ea07c935","Customer portal") ?? "Customer portal"), 'data-ss-portal', selfService.portal_enabled === true) : ''}
              ${guidedFeature ? ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_ff6973be574b0f","Text and email replies") ?? "Text and email replies"), 'data-ss-guided', selfService.deterministic_workflow === true, { tip:(globalThis.PlatformLanguage?.text("settings","m_e4e6b5c910b00a","Customers reply with the number of a time. No AI agent needed.") ?? "Customers reply with the number of a time. No AI agent needed.") }) : ''}
              ${agentFeature ? ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_2b9d234c60ebd5","Agents can read open times") ?? "Agents can read open times"), 'data-ss-agent-read', selfService.agent_read_enabled === true) : ''}
              ${agentFeature ? ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_9bfdd8bb2cc027","Agents can reschedule") ?? "Agents can reschedule"), 'data-ss-agent-write', selfService.agent_write_enabled === true) : ''}
            `) : ''}
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_7b7fe0666fc23f","Rules") ?? "Rules"), `
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_3eb3bf7ffda86b","Minimum notice") ?? "Minimum notice"), ssNumber('data-ss-min-notice', Number(selfPolicy.min_notice_minutes ?? 120), { max:43200, step:15 }) + ssUnit(minutes))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_45ba862ffc756b","Book up to") ?? "Book up to"), ssNumber('data-ss-horizon', Number(selfPolicy.booking_horizon_days ?? 45), { min:1, max:365 }) + ssUnit((globalThis.PlatformLanguage?.htmlText("settings","m_a8f233ed22930a","days ahead") ?? "days ahead")))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_5b16c740afc18f","Changes per appointment") ?? "Changes per appointment"), ssNumber('data-ss-max', Number(selfPolicy.max_reschedules ?? 3), { max:20 }))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_7beb16cd42e5de","Hold a picked time for") ?? "Hold a picked time for"), ssNumber('data-ss-hold', Number(selfPolicy.hold_minutes ?? 5), { min:1, max:30 }) + ssUnit(minutes))}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_2fc446609c007c","Assign to") ?? "Assign to"), `<select class="ss-input" data-ss-assignment>${ssOptions([['best_available', (globalThis.PlatformLanguage?.text("settings","m_daeed1c0def75c","Best available") ?? "Best available")], ['preserve', (globalThis.PlatformLanguage?.text("settings","m_92c96961d02fca","Keep current assignment") ?? "Keep current assignment")], ['customer_choice', (globalThis.PlatformLanguage?.text("settings","m_f0efb4798502a2","Let customer choose") ?? "Let customer choose")]], ['preserve', 'customer_choice'].includes(selfPolicy.assignment_mode) ? selfPolicy.assignment_mode : 'best_available')}</select>`)}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_38e78e81841b50","Approval") ?? "Approval"), `<select class="ss-input" data-ss-approval>${ssOptions([['automatic', (globalThis.PlatformLanguage?.text("settings","m_18cf443d1817db","Apply immediately") ?? "Apply immediately")], ['required', (globalThis.PlatformLanguage?.text("settings","m_d7948ea88e21e1","Require staff approval") ?? "Require staff approval")]], selfPolicy.reschedule_approval === 'required' ? 'required' : 'automatic')}</select>`)}
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_03235507bba746","Tell the customer the decision by") ?? "Tell the customer the decision by"), `<select class="ss-input" data-ss-customer-notification>${ssOptions([['none', (globalThis.PlatformLanguage?.text("settings","m_c397a240c1f8c1","Portal only") ?? "Portal only")], ['sms', (globalThis.PlatformLanguage?.text("settings","m_def279b4381c15","Text message") ?? "Text message")], ['email', (globalThis.PlatformLanguage?.text("settings","m_5d2b9327181e33","Email") ?? "Email")], ['both', (globalThis.PlatformLanguage?.text("settings","m_9543ea7e37ff8d","Text and email") ?? "Text and email")]], ['sms', 'email', 'both'].includes(selfPolicy.reschedule_customer_notification) ? selfPolicy.reschedule_customer_notification : 'none')}</select>`)}
              ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_f0f9942152a4bf","Notify staff when a customer reschedules") ?? "Notify staff when a customer reschedules"), 'data-ss-staff-notification', selfPolicy.reschedule_staff_notification === true)}
              ${ssSwitch((globalThis.PlatformLanguage?.htmlText("settings","m_af3fed482d45d3","Review to-do when approval is required") ?? "Review to-do when approval is required"), 'data-ss-review-todo', selfPolicy.reschedule_review_todo !== false)}
            `)}
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_820b9cb136d6ed","Messages") ?? "Messages"), `
              ${copy('intro', (globalThis.PlatformLanguage?.htmlText("settings","m_633f7365b32e3c","Introduction") ?? "Introduction"), "Let's find another time that works.")}
              ${copy('slot_prompt', (globalThis.PlatformLanguage?.htmlText("settings","m_c38d80de16c203","Choice prompt") ?? "Choice prompt"), 'Reply with the number of the time you prefer, or use your project portal.')}
              ${copy('success', (globalThis.PlatformLanguage?.htmlText("settings","m_c1330d34366e71","Success message") ?? "Success message"), "You're all set. Your appointment has been moved to {{appointment_time}}.")}
              ${copy('requested', (globalThis.PlatformLanguage?.htmlText("settings","m_bd585f0df980a6","Request submitted") ?? "Request submitted"), 'Your request has been submitted. Your original appointment stays in place until our team reviews the change.')}
              ${copy('approved', (globalThis.PlatformLanguage?.htmlText("settings","m_d1705775bd4abd","Request approved") ?? "Request approved"), 'Your appointment change has been confirmed for {{appointment_time}}.')}
              ${copy('declined', (globalThis.PlatformLanguage?.htmlText("settings","m_e8fb402621c180","Request declined") ?? "Request declined"), "We couldn't approve the requested appointment change. Your original appointment is still reserved.")}
              ${copy('no_slots', (globalThis.PlatformLanguage?.htmlText("settings","m_432be520abf01c","No openings message") ?? "No openings message"), "We couldn't find an open time in that range. Our team will follow up.")}
            `, { tip:`${(globalThis.PlatformLanguage?.text("settings","reschedule_words_tip","The portal and email use the grey words until you write your own. Texts are sent only in words you write.") ?? "The portal and email use the grey words until you write your own. Texts are sent only in words you write.")} ${(globalThis.PlatformLanguage?.text("settings","m_adf4f0e063e6d2","Placeholders:") ?? "Placeholders:")} {{appointment_time}}` })}
            ${saveButton('rescheduling')}
          </div>
          <div class="ss-view" data-sched-pane="assignment" hidden>
            ${ssGroup((globalThis.PlatformLanguage?.htmlText("settings","m_8e790a3da446b3","Double booking") ?? "Double booking"), `
              ${ssItem((globalThis.PlatformLanguage?.htmlText("settings","m_3ca5d8bb04ad68","When an assignee is already booked") ?? "When an assignee is already booked"), `<select class="ss-input" data-ss-assignee-overlap>${overlapOptions(assigneeOverlap)}</select>`, { tip:(globalThis.PlatformLanguage?.text("settings","m_d3eaa4a3491736","How many jobs an assignee can hold at once comes from its units.") ?? "How many jobs an assignee can hold at once comes from its units.") })}
              ${resourceRows.length ? `<div class="ss-item ss-resource ss-resource-head"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_47914910b3588f","Group") ?? "Group")}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_f55f15cdf3fa3f","When already booked") ?? "When already booked")}</span><span>${resourceFeature ? (globalThis.PlatformLanguage?.htmlText("settings","m_7faade94d753e9","Extra buffer") ?? "Extra buffer") : ''}</span></div>` : ''}
              ${resourceRows.map((row) => `<div class="ss-item ss-resource" data-ss-resource="${escapeHtml(row.key)}"><div class="ss-label">${escapeHtml(row.name)}</div><select class="ss-input" data-ss-resource-overlap aria-label="${escapeHtml(row.name)}">${overlapOptions(['warn', 'block', 'allow'].includes(assigneeOverlaps[row.key]) ? assigneeOverlaps[row.key] : 'inherit', true)}</select><div class="ss-control">${resourceFeature ? ssNumber('data-ss-resource-buffer', Number(row.rule.buffer_minutes || 0), { max:240, step:5 }) + ssUnit(minutes) : ''}</div></div>`).join('')}
            `)}
            <h4 class="ss-group-title ss-heading">${(globalThis.PlatformLanguage?.htmlText("settings","m_6bf7b6340b7e9c","Who can be assigned") ?? "Who can be assigned")}${ssHelp((globalThis.PlatformLanguage?.text("settings","m_5b660ae5ba98b5","Each kind of assignee is an alternative. Within one, every chosen role, kind and tag must match.") ?? "Each kind of assignee is an alternative. Within one, every chosen role, kind and tag must match."))}</h4>
            ${Object.entries(schedulingConfig?.scheduling?.event_types || schedulingConfig?.event_types || {}).map(([eventTypeId, eventType]) => eventAssignmentPolicyHtml(eventTypeId, eventType)).join('')}
            ${saveButton('assignment')}
          </div>
          <div class="cs-note" id="liSchedulingStatus" role="status"></div>
        `;
        paneScheduling.querySelectorAll('[data-settings-subtab^="scheduling:"]').forEach((button) => button.addEventListener('click', () => showSchedulingView(button.dataset.settingsSubtabValue, { route:true })));
        showSchedulingView(initialView);
        const presetHost = paneScheduling.querySelector('[data-sched-presets]');
        (async () => {
          if (!window.FirstMateAppointmentSettings) {
            await (window.__appointmentSettingsLoading ||= new Promise((resolve, reject) => {
              const script = document.createElement('script');
              script.src = '/libraries/appointment-booking/settings.js?v=20261118-fm557-needs-project';
              script.onload = resolve;
              script.onerror = () => reject(new Error('Could not load appointment presets.'));
              document.head.append(script);
            }));
          }
          if (presetHost.isConnected) await window.FirstMateAppointmentSettings.mount(presetHost, orgId);
        })().catch(error => { presetHost.textContent = error.message; });
        renderAppointmentConfirmations(paneScheduling, orgId, branchId).catch(() => null);
        const checkedOr = (selector, fallback) => {
          const input = paneScheduling.querySelector(selector);
          return input ? input.checked === true : fallback === true;
        };
        // A row a feature hides is not drawn: keep what is stored for it.
        const collectSelfService = () => ({
          ...selfService,
          enabled:checkedOr('[data-ss-enabled]', selfService.enabled),
          portal_enabled:checkedOr('[data-ss-portal]', selfService.portal_enabled),
          deterministic_workflow:checkedOr('[data-ss-guided]', selfService.deterministic_workflow),
          agent_read_enabled:checkedOr('[data-ss-agent-read]', selfService.agent_read_enabled),
          agent_write_enabled:checkedOr('[data-ss-agent-write]', selfService.agent_write_enabled),
          default_policy:{
            ...selfPolicy,
            enabled:true,
            actions:['reschedule'],
            min_notice_minutes:Number(paneScheduling.querySelector('[data-ss-min-notice]')?.value || 120),
            booking_horizon_days:Number(paneScheduling.querySelector('[data-ss-horizon]')?.value || 45),
            max_reschedules:Number(paneScheduling.querySelector('[data-ss-max]')?.value ?? 3),
            hold_minutes:Number(paneScheduling.querySelector('[data-ss-hold]')?.value || 5),
            assignment_mode:paneScheduling.querySelector('[data-ss-assignment]')?.value || 'best_available',
            reschedule_approval:paneScheduling.querySelector('[data-ss-approval]')?.value || 'automatic',
            reschedule_staff_notification:checkedOr('[data-ss-staff-notification]', false),
            reschedule_review_todo:checkedOr('[data-ss-review-todo]', true),
            reschedule_customer_notification:paneScheduling.querySelector('[data-ss-customer-notification]')?.value || 'none',
            // A field nobody wrote in is not saved: the portal and email use the grey words, and texts stay as they were.
            messages:{ ...selfMessages, ...Object.fromEntries(Array.from(paneScheduling.querySelectorAll('[data-ss-copy]')).filter((input) => input.value.trim() || typeof selfMessages[input.dataset.ssCopy] === 'string').map((input) => [input.dataset.ssCopy, input.value])) }
          }
        });
        const collectTravel = () => {
          const speed = paneScheduling.querySelector('[data-ss-speed]');
          const multiplier = paneScheduling.querySelector('[data-ss-multiplier]');
          return {
            ...travelPolicy,
            enabled:checkedOr('[data-ss-travel]', travelPolicy.enabled),
            average_speed_mph:speed ? Number(speed.value || 28) : Number(travelPolicy.average_speed_mph || 28),
            multiplier:multiplier ? Number(multiplier.value || 1.25) : Number(travelPolicy.multiplier || 1.25)
          };
        };
        const collectResourceAvailability = () => {
          const next = { ...resourceAvailability };
          paneScheduling.querySelectorAll('[data-ss-resource]').forEach((row) => {
            const stored = workforceObject(next[row.dataset.ssResource]);
            const buffer = row.querySelector('[data-ss-resource-buffer]');
            next[row.dataset.ssResource] = {
              ...Object.fromEntries(['working_hours', 'exceptions', 'travel_enabled'].filter((field) => field in stored).map((field) => [field, stored[field]])),
              enabled:true,
              buffer_minutes:buffer ? Number(buffer.value || 0) : Number(stored.buffer_minutes || 0)
            };
          });
          return next;
        };
        const saveAssigneeOverlaps = async () => {
          for (const row of paneScheduling.querySelectorAll('[data-ss-resource]')) {
            const key = row.dataset.ssResource, overlap = row.querySelector('[data-ss-resource-overlap]')?.value || 'inherit';
            if (overlap === (assigneeOverlaps[key] || 'inherit')) continue;
            const split = key.indexOf(':');
            await window.PlatformAPI.request(assigneeSchedulingPath(), { method:'PUT', body:{ assignee:{ type:key.slice(0, split), id:key.slice(split + 1) }, overlap } });
            assigneeOverlaps[key] = overlap;
          }
        };
        const syncDayRows = () => {
          const globalStart = $('#liSalesStart', paneScheduling)?.value || '09:00';
          const globalEnd = $('#liSalesEnd', paneScheduling)?.value || '17:00';
          paneScheduling.querySelectorAll('[data-li-day-row]').forEach((row) => {
            const day = row.getAttribute('data-li-day-row') || '';
            const active = !!paneScheduling.querySelector(`.li-day-button.active[data-li-day="${day}"]`);
            row.classList.toggle('disabled', !active);
            const startInput = row.querySelector(`[data-li-day-start="${day}"]`);
            const endInput = row.querySelector(`[data-li-day-end="${day}"]`);
            if (startInput) {
              startInput.disabled = !active;
              if (!startInput.value) startInput.value = globalStart;
            }
            if (endInput) {
              endInput.disabled = !active;
              if (!endInput.value) endInput.value = globalEnd;
            }
          });
        };
        paneScheduling.querySelectorAll('.li-day-button[data-li-day]').forEach((button) => {
          button.addEventListener('click', () => {
            const wasActive = button.classList.contains('active');
            button.classList.toggle('active', !wasActive);
            const day = button.dataset.liDay || '';
            const startInput = paneScheduling.querySelector(`[data-li-day-start="${day}"]`);
            const endInput = paneScheduling.querySelector(`[data-li-day-end="${day}"]`);
            if (!wasActive) {
              if (startInput && !startInput.value) startInput.value = $('#liSalesStart', paneScheduling)?.value || '09:00';
              if (endInput && !endInput.value) endInput.value = $('#liSalesEnd', paneScheduling)?.value || '17:00';
            }
            syncDayRows();
          });
        });
        $('#liUseDaySpecificHours', paneScheduling)?.addEventListener('change', (event) => {
          $('#liDaySpecificHours', paneScheduling)?.classList.toggle('active', !!event.currentTarget.checked);
          syncDayRows();
        });
        ['liSalesStart', 'liSalesEnd'].forEach((id) => {
          $(`#${id}`, paneScheduling)?.addEventListener('change', () => {
            paneScheduling.querySelectorAll(`[data-li-day-${id === 'liSalesStart' ? 'start' : 'end'}]`).forEach((input) => {
              if (!input.dataset.customized) input.value = $(`#${id}`, paneScheduling)?.value || input.value;
            });
          });
        });
        paneScheduling.querySelectorAll('[data-li-day-start],[data-li-day-end]').forEach((input) => {
          input.addEventListener('input', () => { input.dataset.customized = '1'; });
        });
        paneScheduling.querySelector('[data-ss-travel]')?.addEventListener('change', (event) => {
          paneScheduling.querySelector('[data-ss-capacity]')?.toggleAttribute('data-travel-off', !event.currentTarget.checked);
        });
        paneScheduling.querySelectorAll('[data-policy-subject]').forEach((input) => input.addEventListener('change', () => {
          input.closest('.ss-policy-rule')?.toggleAttribute('data-off', !input.checked);
        }));
        // Every tab's (hidden) Save saves the whole branch policy; saves run one after another and never redraw the pane.
        let saving = Promise.resolve();
        const saveScheduling = async () => {
          const status = $('#liSchedulingStatus', paneScheduling);
          const start = normalizeTime($('#liSalesStart', paneScheduling)?.value, '09:00');
          const end = normalizeTime($('#liSalesEnd', paneScheduling)?.value, '17:00');
          const duration = Number($('#liSalesDuration', paneScheduling)?.value || 60);
          const slot = Number($('#liSalesSlot', paneScheduling)?.value || 30);
          const buffer = Number($('#liSalesBuffer', paneScheduling)?.value || 30);
          const days = Array.from(paneScheduling.querySelectorAll('.li-day-button.active[data-li-day]')).map((dayButton) => Number(dayButton.dataset.liDay));
          const perDay = {};
          dayLabels.forEach(([value]) => {
            perDay[Number(value)] = {
              start: normalizeTime(paneScheduling.querySelector(`[data-li-day-start="${value}"]`)?.value, start),
              end: normalizeTime(paneScheduling.querySelector(`[data-li-day-end="${value}"]`)?.value, end)
            };
          });
          try {
            if (status) status.textContent = '';
            await saveSchedulingWindow({
              start,
              end,
              days,
              duration,
              slot,
              buffer,
              perDay,
              useDaySpecificHours: !!$('#liUseDaySpecificHours', paneScheduling)?.checked,
              applyLimitsToInternalUsers: !!$('#liApplyInternalLimits', paneScheduling)?.checked,
              eventPolicies: collectEventAssignmentPolicies(),
              selfService:collectSelfService(),
              travel:collectTravel(),
              redundancy:{ ...redundancyPolicy, reserve_count:Number(paneScheduling.querySelector('[data-ss-reserve]')?.value || 0) },
              resourceAvailability:collectResourceAvailability(),
              assigneeOverlap:paneScheduling.querySelector('[data-ss-assignee-overlap]')?.value || 'warn'
            });
            await saveAssigneeOverlaps();
            showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_993ae2db96a8ab","Scheduling settings updated.") ?? "Scheduling settings updated."), true);
          } catch(e) {
            if (status) status.textContent = e?.message || 'Could not save scheduling settings.';
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), e?.message || 'Could not save scheduling settings.', false);
          }
        };
        paneScheduling.querySelectorAll('[data-sched-save]').forEach((button) => button.addEventListener('click', () => {
          saving = saving.then(saveScheduling);
        }));
        syncDayRows();
      };
      render();
    }
    function callListsApiBase(){
      return '/v1/call-lists';
    }
    async function callListsRequest(path, options = {}){
      const response = await fetch(`${callListsApiBase()}${path}`, {
        credentials:'include',
        headers:{ Accept:'application/json', ...(options.body ? { 'Content-Type':'application/json' } : {}), ...(options.headers || {}) },
        ...options
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok === false) throw new Error(data?.message || data?.error || 'Could not update call lists.');
      return data;
    }
    function callListClone(value = {}){
      return JSON.parse(JSON.stringify(value || {}));
    }
    function callListDraft(value = {}){
      const source = workforceObject(value);
      return {
        ...callListClone(source),
        key:workforceText(source.key),
        title:workforceText(source.title),
        description:workforceText(source.description),
        kind:workforceText(source.kind, 'general'),
        icon:workforceText(source.icon, 'fa-phone'),
        tone:workforceText(source.tone, 'default'),
        status:workforceText(source.status, 'active'),
        sort_order:Number(source.sort_order || 0),
        assigned_user_ids:workforceUniqueIds(source.assigned_user_ids),
        assigned_role_ids:workforceUniqueIds(source.assigned_role_ids),
        metadata:workforceObject(source.metadata)
      };
    }
    function callListKindLabel(kind){
      return ({ lead:'Lead intake', follow_up:'Call backs', signature:'Signed customer', production:'Production', customer:'Customer care', general:'General' })[workforceText(kind)] || workforceText(kind).replace(/[_-]+/g, ' ') || 'General';
    }
    function callListAssignmentLabel(list){
      const users = workforceArray(list?.assigned_user_ids).length;
      const roles = workforceArray(list?.assigned_role_ids).length;
      if (!users && !roles) return 'Everyone with Calls access';
      return [roles ? `${roles} role${roles === 1 ? '' : 's'}` : '', users ? `${users} person${users === 1 ? '' : 's'}` : ''].filter(Boolean).join(' or ');
    }
    async function loadCallWorkflowLists(options = {}){
      if (callWorkflowUi.loaded && !options.refresh) return callWorkflowUi;
      if (callWorkflowUi.loading && !options.refresh) return callWorkflowUi.loading;
      const orgId = currentOrgId();
      const requestSeq = ++callWorkflowUi.requestSeq;
      callWorkflowUi.loading = Promise.all([
        callListsRequest(`/organizations/${encodeURIComponent(orgId)}/call-lists`),
        loadWorkforceContext().catch(() => workforceUi)
      ]).then(([result]) => {
        if (requestSeq !== callWorkflowUi.requestSeq) return callWorkflowUi;
        callWorkflowUi.lists = workforceArray(result?.call_lists).map(callListDraft);
        callWorkflowUi.loaded = true;
        const selected = callWorkflowUi.lists.find((list) => list.key === callWorkflowUi.selectedKey)
          || callWorkflowUi.lists.find((list) => list.status === 'active') || callWorkflowUi.lists[0];
        if (selected && callWorkflowUi.selectedKey !== '__new__') {
          callWorkflowUi.selectedKey = selected.key;
          callWorkflowUi.draft = callListDraft(selected);
        }
        return callWorkflowUi;
      }).finally(() => { callWorkflowUi.loading = null; });
      return callWorkflowUi.loading;
    }
    function callWorkflowRoleChoices(draft){
      const roles = workforceUi.accessRoles.map((role) => ({
        id:workforceText(role.id, role.role_id),
        label:workforceText(role.label, role.name, role.title, role.id)
      })).filter((role) => role.id);
      return roles.map((role) => `<button class="cw-chip ${draft.assigned_role_ids.includes(role.id) ? 'selected' : ''}" type="button" data-cw-role="${escapeHtml(role.id)}">${escapeHtml(role.label)}</button>`).join('')
        || `<span class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_9d9788085ac33f","No access roles are configured yet. You can still enter role IDs below.") ?? "No access roles are configured yet. You can still enter role IDs below.")}</span>`;
    }
    function callWorkflowUserChoices(draft){
      const users = workforceUi.allUsers.filter((user) => workforceText(user.status).toLowerCase() !== 'disabled').slice(0, 60);
      return users.map((user) => {
        const id = workforceText(user.id, user.user_id);
        const label = workforceText(user.name, user.display_name, user.email, id);
        return `<button class="cw-chip ${draft.assigned_user_ids.includes(id) ? 'selected' : ''}" type="button" data-cw-user="${escapeHtml(id)}" title="${escapeHtml(workforceText(user.email))}">${escapeHtml(label)}</button>`;
      }).join('') || `<span class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_f019015e9b8cac","No active people were found.") ?? "No active people were found.")}</span>`;
    }
    function renderCallWorkflowWorkspace(){
      const lists = callWorkflowUi.lists;
      const draft = callWorkflowUi.draft;
      const activeCount = lists.filter((list) => list.status === 'active').length;
      const pendingCount = lists.reduce((sum, list) => sum + Number(list.pending_count || 0), 0);
      const assignedCount = lists.filter((list) => list.assigned_user_ids.length || list.assigned_role_ids.length).length;
      const filtered = lists.filter((list) => !callWorkflowUi.search || `${list.title} ${list.key} ${list.kind}`.toLowerCase().includes(callWorkflowUi.search.toLowerCase()));
      const listMarkup = filtered.map((list) => `<div class="cw-list-item ${callWorkflowUi.selectedKey === list.key ? 'active' : ''}" data-cw-list="${escapeHtml(list.key)}" data-tone="${escapeHtml(list.tone)}" data-search="${escapeHtml(`${list.title} ${list.key} ${list.kind}`.toLowerCase())}" role="button" tabindex="0">
        <span class="cw-list-icon"><i class="fas ${escapeHtml(list.icon || 'fa-phone')}"></i></span><span class="cw-list-copy"><strong>${escapeHtml(list.title)}</strong><span>${escapeHtml(callListKindLabel(list.kind))} · ${list.status === 'active' ? escapeHtml(callListAssignmentLabel(list)) : 'Inactive'}</span></span><span class="cw-count ${Number(list.pending_count || 0) ? 'has-calls' : ''}">${Number(list.pending_count || 0)}</span>
      </div>`).join('') || `<div class="cw-empty" style="min-height:180px"><div><i class="fas fa-magnifying-glass"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_35c4be17ab5530","No matching lists") ?? "No matching lists")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_c8284dfd7645f8","Try a different search or create a new list.") ?? "Try a different search or create a new list.")}</span></div></div>`;
      let editor = `<div class="cw-empty"><div><i class="fas fa-list-check"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_0e77465d2df6c0","Select a call list") ?? "Select a call list")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_463f28d47865a2","Choose a list to control who sees it and how it appears in Calls.") ?? "Choose a list to control who sees it and how it appears in Calls.")}</span></div></div>`;
      if (draft) {
        const isNew = callWorkflowUi.selectedKey === '__new__';
        const managed = workforceText(draft.metadata?.managed_by) === 'scope_automation';
        editor = `<div class="cw-editor-head"><div class="cw-editor-title"><span class="cw-list-icon"><i class="fas ${String(escapeHtml(draft.icon || 'fa-phone'))}"></i></span><div><h4>${String(escapeHtml(draft.title || (globalThis.PlatformLanguage?.text("settings","m_d2459194a46e7e","New call list") ?? "New call list")))}</h4><p>${String(isNew ? 'Create an organization-wide queue.' : `${Number(draft.pending_count || 0)} pending call${Number(draft.pending_count || 0) === 1 ? '' : 's'} · ${escapeHtml(callListAssignmentLabel(draft))}`)}</p></div></div><div class="cw-switch-row"><span>${String(draft.status === 'active' ? 'Active' : 'Inactive')}</span><button class="cw-switch ${String(draft.status === 'active' ? 'on' : '')}" type="button" data-cw-active aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_058412d3e429ee","Toggle list status") ?? "Toggle list status")}" aria-pressed="${String(draft.status === 'active')}"></button></div></div>
          <section class="cw-section"><div class="cw-section-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_4939d2238bc1e0","List details") ?? "List details")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_ab20966c7dc4ac","The name and appearance callers see in the Calls tab.") ?? "The name and appearance callers see in the Calls tab.")}</span></div></div><div class="cw-form-grid">
            <label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_48a52dec920f8b","List name") ?? "List name")}</span><input data-cw-field="title" value="${String(escapeHtml(draft.title))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_6c62aae02ca220","Mid-project check-ins") ?? "Mid-project check-ins")}"></label>
            <label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_cab566faf07d28","List key") ?? "List key")}</span><input data-cw-field="key" value="${String(escapeHtml(draft.key))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_999150047f9ffd","mid_project_checkins") ?? "mid_project_checkins")}" ${String(isNew ? '' : 'readonly')}></label>
            <label class="cw-field wide"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_aa136ecb65672f","Description") ?? "Description")}</span><textarea data-cw-field="description" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_bc621d59c73e9f","Explain when a call belongs here.") ?? "Explain when a call belongs here.")}">${String(escapeHtml(draft.description))}</textarea></label>
            <label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_64d67127744574","Call type") ?? "Call type")}</span><select data-cw-field="kind">${String([['lead','Lead intake'],['follow_up','Call backs'],['signature','Signed customer'],['production','Production'],['customer','Customer care'],['general','General']].map(([value,label]) => `<option value="${value}" ${draft.kind === value ? 'selected' : ''}>${label}</option>`).join(''))}</select></label>
            <div class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_444eb2577d10b1","Display icon") ?? "Display icon")}</span><div class="cw-visual-row">${String([['fa-phone','Phone'],['fa-phone-volume','Outgoing call'],['fa-clock','Clock'],['fa-handshake','Handshake'],['fa-helmet-safety','Production'],['fa-headset','Customer care'],['fa-list-check','Checklist']].map(([value,label]) => `<button class="cw-visual-option ${draft.icon === value ? 'selected' : ''}" type="button" data-cw-icon="${value}" aria-label="${label}" title="${label}" aria-pressed="${draft.icon === value}"><i class="fas ${value}"></i></button>`).join(''))}</div></div>
            <label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_9faac7258df0a0","Color treatment") ?? "Color treatment")}</span><select data-cw-field="tone">${String([['default','Blue'],['lead','Blue · Leads'],['followup','Purple · Follow-ups'],['customer','Green · Customers'],['production','Orange · Production']].map(([value,label]) => `<option value="${value}" ${draft.tone === value ? 'selected' : ''}>${label}</option>`).join(''))}</select></label>
            <div class="cw-field cw-tone-picker"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_9faac7258df0a0","Color treatment") ?? "Color treatment")}</span><div class="cw-visual-row">${String([['default','Blue','#2563eb'],['lead','Lead blue','#3538cd'],['followup','Purple','#7f56d9'],['customer','Green','#079455'],['production','Orange','#c2410c']].map(([value,label,color]) => `<button class="cw-visual-option tone ${draft.tone === value ? 'selected' : ''}" style="--call-tone:${color}" type="button" data-cw-tone="${value}" aria-label="${label}" title="${label}" aria-pressed="${draft.tone === value}"></button>`).join(''))}</div></div>
            <label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_0505c57e04e7ce","Display order") ?? "Display order")}</span><input type="number" data-cw-field="sort_order" value="${String(Number(draft.sort_order || 0))}" min="0" step="10"></label>
          </div></section>
          <section class="cw-section"><div class="cw-section-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_dc49c965d875f0","Who handles these calls?") ?? "Who handles these calls?")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_81d376e79d4d54","Leave the list open to everyone, or route it to specific roles and people.") ?? "Leave the list open to everyone, or route it to specific roles and people.")}</span></div><div class="cw-assignment-summary"><button class="cw-mode ${String(!draft.assigned_role_ids.length && !draft.assigned_user_ids.length ? 'active' : '')}" type="button" data-cw-everyone><i class="fas fa-users"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_7997fdde9802e5"," Everyone") ?? " Everyone")}</button><button class="cw-mode ${String(draft.assigned_role_ids.length || draft.assigned_user_ids.length ? 'active' : '')}" type="button" data-cw-restricted><i class="fas fa-user-lock"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9102fddfe2fd7b"," Assigned only") ?? " Assigned only")}</button></div></div>
            <div class="cw-choice-group"><span class="cw-choice-label">${(globalThis.PlatformLanguage?.htmlText("settings","m_0728ce1a29afca","Roles") ?? "Roles")}</span><div class="cw-chips">${String(callWorkflowRoleChoices(draft))}</div><label class="cw-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_88aa87a29a7174","Role IDs") ?? "Role IDs")}</span><input data-cw-role-ids value="${String(escapeHtml(draft.assigned_role_ids.join(', ')))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_8faa76bd574917","office, production") ?? "office, production")}"></label></div>
            <div class="cw-choice-group"><span class="cw-choice-label">${(globalThis.PlatformLanguage?.htmlText("settings","m_290e094a10f572","Specific people") ?? "Specific people")}</span><div class="cw-chips">${String(callWorkflowUserChoices(draft))}</div></div>
          </section>
          <section class="cw-section"><div class="cw-section-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_5cd547e56ead7c","Workflow connection") ?? "Workflow connection")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_1067e5ca14f97a","Scopes and automations add work to this list by its stable key.") ?? "Scopes and automations add work to this list by its stable key.")}</span></div></div><div class="cw-origin"><i class="fas ${String(managed ? 'fa-wand-magic-sparkles' : 'fa-code-branch')}"></i><div><strong>${String(managed ? 'Managed by scope automation' : 'Ready for scopes and automations')}</strong><span>${String(managed ? 'Completing a call completes its linked scope work item.' : 'Use crm.callLists.add.v1 on a work node’s onReady hook.')}</span></div><button class="cw-key" type="button" data-cw-copy title="${(globalThis.PlatformLanguage?.htmlText("settings","m_b1d41127305f1f","Copy list key") ?? "Copy list key")}">${String(escapeHtml(draft.key || 'set_a_key'))}</button></div></section>
          <section class="cw-section"><div class="cw-section-head"><div><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_265cb02467b2cb","Caller flow") ?? "Caller flow")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_bbcb89676c6ce9","Every list shares the fast, consistent disposition flow.") ?? "Every list shares the fast, consistent disposition flow.")}</span></div></div><div class="cw-flow"><div class="cw-flow-step"><i class="fas fa-phone"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_8d4eaa0da004be","Call") ?? "Call")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_37bf5f28ecf6fc","Work through the queue one contact at a time.") ?? "Work through the queue one contact at a time.")}</span></div><div class="cw-flow-step"><i class="fas fa-clipboard-check"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_f303d69f775dc0","Record outcome") ?? "Record outcome")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_41fadcef284d5a","Answered, voicemail, no answer, or skip.") ?? "Answered, voicemail, no answer, or skip.")}</span></div><div class="cw-flow-step"><i class="fas fa-check-double"></i><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_288a893aca6efa","Complete or follow up") ?? "Complete or follow up")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_db3adb9e5481e3","Finish linked work or schedule the next call.") ?? "Finish linked work or schedule the next call.")}</span></div></div></section>
          <div class="cw-editor-actions"><span class="cw-status" id="cwStatus"></span><div class="cw-action-row"><button class="cw-btn" type="button" data-cw-reset>${(globalThis.PlatformLanguage?.htmlText("settings","m_955ed36bc1820f","Discard changes") ?? "Discard changes")}</button><button class="cw-btn primary" type="button" data-cw-save ${String(callWorkflowUi.saving ? 'disabled' : '')}><i class="fas fa-floppy-disk"></i> ${String(callWorkflowUi.saving ? 'Saving…' : isNew ? 'Create list' : 'Save list')}</button></div></div>`;
      }
      paneCallWorkflows.innerHTML = `<div class="cw-page"><header class="cw-top"><div><div class="cw-eyebrow">${(globalThis.PlatformLanguage?.htmlText("settings","m_68f1423b4d6f83","CRM · Calls") ?? "CRM · Calls")}</div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_45e0ea42bd7f61","Call workflows") ?? "Call workflows")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_6e2d092e708a09","Organize calls into real queues, control which team handles each one, and connect project scopes to the right list.") ?? "Organize calls into real queues, control which team handles each one, and connect project scopes to the right list.")}</p></div><div class="cw-top-actions"><button class="cw-btn" type="button" data-cw-refresh><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4f524800833039"," Refresh") ?? " Refresh")}</button><button class="cw-btn" type="button" data-cw-open><i class="fas fa-phone"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_07e64910ede841"," Open Calls") ?? " Open Calls")}</button><button class="cw-btn primary" type="button" data-cw-new><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9307f6f8b8e9f1"," New call list") ?? " New call list")}</button></div></header>
        <div class="cw-overview"><div class="cw-stat"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_cdce2be16f3cc8","Total lists") ?? "Total lists")}</span><strong>${String(lists.length)}</strong></div><div class="cw-stat live"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_3689c34b89cd39","Active lists") ?? "Active lists")}</span><strong>${String(activeCount)}</strong></div><div class="cw-stat calls"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_dad4a2bcff697f","Calls waiting") ?? "Calls waiting")}</span><strong>${String(pendingCount)}</strong></div><div class="cw-stat assigned"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_f6bf476d818cc0","Team-routed lists") ?? "Team-routed lists")}</span><strong>${String(assignedCount)}</strong></div></div>
        <div class="cw-workspace"><aside class="cw-rail"><div class="cw-rail-head"><div class="cw-rail-title"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_81df0d1019af98","Call lists") ?? "Call lists")}</strong><span>${((v4) => globalThis.PlatformLanguage?.htmlText("settings","m_de53f50a4d51f6",`${v4} configured`,{v4}) ?? `${v4} configured`)(lists.length)}</span></div><label class="cw-search"><i class="fas fa-magnifying-glass"></i><input value="${String(escapeHtml(callWorkflowUi.search))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c28f246d7741d6","Find a list") ?? "Find a list")}" data-cw-search></label></div><div class="cw-list">${String(listMarkup)}</div></aside><main class="cw-editor">${String(editor)}</main></div></div>`;
      bindCallWorkflowWorkspace();
    }
    function bindCallWorkflowWorkspace(){
      paneCallWorkflows.querySelectorAll('[data-cw-list]').forEach((item) => {
        const select = () => { const list=callWorkflowUi.lists.find((entry) => entry.key === item.dataset.cwList); if(!list)return; callWorkflowUi.selectedKey=list.key; callWorkflowUi.draft=callListDraft(list); renderCallWorkflowWorkspace(); };
        item.addEventListener('click', select); item.addEventListener('keydown', (event) => { if(event.key === 'Enter' || event.key === ' '){event.preventDefault();select();} });
      });
      paneCallWorkflows.querySelector('[data-cw-search]')?.addEventListener('input', (event) => {
        callWorkflowUi.search=event.target.value;
        const query=callWorkflowUi.search.trim().toLowerCase();
        paneCallWorkflows.querySelectorAll('[data-cw-list]').forEach((item) => { item.hidden=!!query && !String(item.dataset.search || '').includes(query); });
      });
      paneCallWorkflows.querySelector('[data-cw-new]')?.addEventListener('click', () => {
        callWorkflowUi.selectedKey='__new__'; callWorkflowUi.draft=callListDraft({ status:'active', kind:'general', icon:'fa-phone', tone:'default', sort_order:(callWorkflowUi.lists.length+1)*10, metadata:{ created_from:'company_settings' } }); renderCallWorkflowWorkspace();
      });
      paneCallWorkflows.querySelector('[data-cw-refresh]')?.addEventListener('click', async () => { callWorkflowUi.loaded=false; await renderCallWorkflows({ refresh:true }); });
      paneCallWorkflows.querySelector('[data-cw-open]')?.addEventListener('click', () => window.Portal?.navigation?.navigate?.({ tab:'calls', sub:null, settingsView:null, settingsEntity:null, callQueue:null, callIndex:null, callStep:null }, { source:'call-workflows-open-calls', ownedKeys:['tab'] }));
      paneCallWorkflows.querySelector('[data-cw-active]')?.addEventListener('click', () => { callWorkflowUi.draft.status=callWorkflowUi.draft.status === 'active' ? 'archived' : 'active'; renderCallWorkflowWorkspace(); });
      paneCallWorkflows.querySelectorAll('[data-cw-icon]').forEach((button) => button.addEventListener('click', () => { callWorkflowUi.draft.icon=button.dataset.cwIcon;renderCallWorkflowWorkspace(); }));
      paneCallWorkflows.querySelectorAll('[data-cw-tone]').forEach((button) => button.addEventListener('click', () => { callWorkflowUi.draft.tone=button.dataset.cwTone;renderCallWorkflowWorkspace(); }));
      paneCallWorkflows.querySelectorAll('[data-cw-field]').forEach((input) => input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => {
        const key=input.dataset.cwField; let value=input.value;
        if(key === 'key') value=value.toLowerCase().replace(/[^a-z0-9._-]+/g,'_').replace(/^_+|_+$/g,'');
        if(key === 'sort_order') value=Number(value || 0);
        callWorkflowUi.draft[key]=value;
      }));
      paneCallWorkflows.querySelector('[data-cw-everyone]')?.addEventListener('click', () => { callWorkflowUi.draft.assigned_role_ids=[];callWorkflowUi.draft.assigned_user_ids=[];renderCallWorkflowWorkspace(); });
      paneCallWorkflows.querySelector('[data-cw-restricted]')?.addEventListener('click', () => { if(!callWorkflowUi.draft.assigned_role_ids.length && !callWorkflowUi.draft.assigned_user_ids.length){const first=workforceUi.accessRoles[0];const id=workforceText(first?.id,first?.role_id);if(id)callWorkflowUi.draft.assigned_role_ids=[id];}renderCallWorkflowWorkspace(); });
      paneCallWorkflows.querySelectorAll('[data-cw-role]').forEach((button) => button.addEventListener('click', () => { const id=button.dataset.cwRole;const ids=new Set(callWorkflowUi.draft.assigned_role_ids);ids.has(id)?ids.delete(id):ids.add(id);callWorkflowUi.draft.assigned_role_ids=[...ids];renderCallWorkflowWorkspace(); }));
      paneCallWorkflows.querySelectorAll('[data-cw-user]').forEach((button) => button.addEventListener('click', () => { const id=button.dataset.cwUser;const ids=new Set(callWorkflowUi.draft.assigned_user_ids);ids.has(id)?ids.delete(id):ids.add(id);callWorkflowUi.draft.assigned_user_ids=[...ids];renderCallWorkflowWorkspace(); }));
      paneCallWorkflows.querySelector('[data-cw-role-ids]')?.addEventListener('input', (event) => { callWorkflowUi.draft.assigned_role_ids=[...new Set(event.target.value.split(',').map((value)=>value.trim()).filter(Boolean))]; });
      paneCallWorkflows.querySelector('[data-cw-copy]')?.addEventListener('click', async () => { const key=callWorkflowUi.draft?.key;if(!key)return;await navigator.clipboard?.writeText?.(key).catch(()=>null);showToast((globalThis.PlatformLanguage?.text("settings","m_16841202d17c7c","Copied") ?? "Copied"),(globalThis.PlatformLanguage?.text("settings","m_c034d862433eed","Call list key copied.") ?? "Call list key copied."),true); });
      paneCallWorkflows.querySelector('[data-cw-reset]')?.addEventListener('click', () => { const current=callWorkflowUi.lists.find((list)=>list.key===callWorkflowUi.selectedKey);callWorkflowUi.draft=current?callListDraft(current):null;renderCallWorkflowWorkspace(); });
      paneCallWorkflows.querySelector('[data-cw-save]')?.addEventListener('click', saveCallWorkflowList);
    }
    async function saveCallWorkflowList(){
      if (callWorkflowUi.saving || !callWorkflowUi.draft) return;
      const draft=callWorkflowUi.draft;
      const status=$('#cwStatus',paneCallWorkflows);
      if(!workforceText(draft.title) || !workforceText(draft.key)){if(status)status.textContent=(globalThis.PlatformLanguage?.text("settings","m_b30ee3bbb8a121","A list name and key are required.") ?? "A list name and key are required.");return;}
      callWorkflowUi.saving=true;renderCallWorkflowWorkspace();
      try{
        const result=await callListsRequest(`/organizations/${encodeURIComponent(currentOrgId())}/call-lists`,{method:'POST',body:JSON.stringify(draft)});
        callWorkflowUi.selectedKey=result.call_list.key;callWorkflowUi.loaded=false;await loadCallWorkflowLists({refresh:true});
        showToast((globalThis.PlatformLanguage?.text("settings","m_adef2db5d83493","Call list saved") ?? "Call list saved"),((v0) => globalThis.PlatformLanguage?.text("settings","m_0d5404a8c66e1a",`${v0} is ready in Calls.`,{v0}) ?? `${v0} is ready in Calls.`)(result.call_list.title),true);renderCallWorkflowWorkspace();
      }catch(error){showToast((globalThis.PlatformLanguage?.text("settings","m_ceb19c5e5f7aa9","Could not save call list") ?? "Could not save call list"),error?.message || 'Please try again.',false);const currentStatus=$('#cwStatus',paneCallWorkflows);if(currentStatus)currentStatus.textContent=error?.message || 'Could not save.';}
      finally{callWorkflowUi.saving=false;renderCallWorkflowWorkspace();}
    }
    async function renderCallWorkflows(options = {}){
      if (!paneCallWorkflows) return;
      if (!callWorkflowUi.loaded || options.refresh) {
        paneCallWorkflows.innerHTML=`<div class="cw-loading"><span><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_74c4de2aa80926"," Loading call lists…") ?? " Loading call lists…")}</span></div>`;
        try { await loadCallWorkflowLists({ refresh:options.refresh === true }); }
        catch(error){ paneCallWorkflows.innerHTML=`<div class="cw-error"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_56fd06d812e322","Call workflows unavailable.") ?? "Call workflows unavailable.")}</strong><br>${String(escapeHtml(error?.message || 'Could not load call lists.'))}</div>`; return; }
      }
      renderCallWorkflowWorkspace();
    }
    async function openStorageCheckoutModal(){
      const billing=window.FirstMatePlatformBilling;
      if(!billing?.isEnabled() || !canPlatformBilling){ window.alert((globalThis.PlatformLanguage?.text("settings","m_335dad2bd6cab9","Ask a billing administrator to enable storage subscriptions for your organization.") ?? "Ask a billing administrator to enable storage subscriptions for your organization."));return; }
      try { if(await billing.choose({orgId:currentOrgId(),productId:'storage',title:storageText('bst_get_more','Get more storage'),icon:'fa-hard-drive'}))await renderStorage(); }
      catch(error){ window.alert(error.message || 'Could not load storage plans.'); }
    }
    // Billing > Storage: everything the organization stores, by kind, against its free storage and storage plan.
    const STORAGE_CATEGORY_COLORS = { photos:'#2563eb', videos:'#7c3aed', audio:'#0e9f9a', documents:'#d97706', data:'#64748b' };
    const storageText = (key, fallback, values) => globalThis.PlatformLanguage?.text("settings", key, fallback, values) ?? fallback;
    const storageHtml = (key, fallback, values) => escapeHtml(storageText(key, fallback, values));
    function storageMoney(minor, currency, digits){
      try { return new Intl.NumberFormat(undefined, { style:'currency', currency:currency || 'USD' }).format(Number(minor || 0) / 10 ** (digits ?? 2)); }
      catch (_) { return `${(Number(minor || 0) / 100).toFixed(2)} ${currency || 'USD'}`; }
    }
    async function loadStorageSummary(fresh){
      const orgId = currentOrgId();
      const base = String(window.PlatformAPI?.baseUrl?.() || '/v1/platform').replace(/\/platform\/?$/, '/platform-billing');
      const result = await window.PlatformAPI.request(`${base}/organizations/${encodeURIComponent(orgId)}/storage${fresh ? '?fresh=1' : ''}`);
      return result.storage;
    }
    function storageBar(summary){
      const scale = Math.max(summary.allowance_bytes || 0, summary.used_bytes || 0, 1);
      const parts = summary.categories.filter((c) => c.bytes > 0).map((c) => `<span style="width:${String(Math.max(0.6, (c.bytes / scale) * 100))}%;background:${STORAGE_CATEGORY_COLORS[c.id] || '#98a2b3'}" title="${escapeHtml(`${c.label}: ${formatStorageBytes(c.bytes)}`)}"></span>`).join('');
      const limitMark = summary.used_bytes > summary.allowance_bytes && summary.allowance_bytes > 0 ? `<i class="sto-bar-limit" style="left:${String((summary.allowance_bytes / scale) * 100)}%"></i>` : '';
      return `<div class="sto-bar" role="img" aria-label="${storageHtml('bst_bar_label', 'Storage used by kind')}">${parts}${limitMark}</div>`;
    }
    function storageCostText(summary){
      return summary.monthly_cents > 0
        ? storageMoney(summary.monthly_cents, summary.currency, summary.minor_digits) + storageText('bst_per_month', ' / month')
        : storageText('bst_free', 'Free');
    }
    function renderBillingStorageStrip(summary){
      const strip = billingRoot?.querySelector('[data-billing-storage-strip]');
      if (!strip) return;
      if (!summary || viewState.billingView === 'storage') { strip.hidden = true; return; }
      const usedText = storageText('bst_strip_used', `${formatStorageBytes(summary.used_bytes)} of ${formatStorageBytes(summary.allowance_bytes)} used`, { used:formatStorageBytes(summary.used_bytes), limit:formatStorageBytes(summary.allowance_bytes) });
      strip.hidden = false;
      strip.innerHTML = `<div class="sto-strip"><div class="sto-strip-text"><strong>${storageHtml('bst_storage', 'Storage')}</strong><span>${escapeHtml(usedText)} · ${escapeHtml(storageCostText(summary))}</span></div>${storageBar(summary)}<button class="sto-btn" type="button" data-open-storage>${storageHtml('bst_view_storage', 'View storage')} <i class="fas fa-chevron-right"></i></button></div>`;
      strip.querySelector('[data-open-storage]')?.addEventListener('click', () => showBillingView('storage', { route:true }));
    }
    function storageStyles(){
      // Same look as the newer Settings tabs (Notifications): rectangular 34px buttons, 10px cards, no pills (GP-224).
      injectCSS('billing_storage_view', `
    .sto{display:grid;gap:16px;max-width:980px;color:#101828;font-size:13px}
    .sto-head{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}.sto-head h3{margin:0;font-size:16px;font-weight:700}.sto-head p{margin:2px 0 0;color:#667085;font-size:13px}
    .sto-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .sto-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;box-sizing:border-box;padding:0 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.05)}
    .sto-btn:hover{background:#f9fafb}.sto-btn:disabled{opacity:.5;cursor:default}.sto-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}.sto-btn i{font-size:12px}
    .sto-btn.primary{background:var(--primary-readable,var(--primary,#d93025));border-color:transparent;color:var(--on-primary,#fff)}.sto-btn.primary:hover{filter:brightness(.94)}
    .sto-btn.danger{color:#b42318}.sto-btn.danger:hover:not(:disabled){background:#fef3f2;border-color:#fda29b}
    .sto-link{border:0;background:none;padding:0;font:inherit;font-weight:600;color:inherit;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
    .sto-card{border:1px solid #e4e7ec;border-radius:10px;background:#fff;min-width:0}
    .sto-usage{display:grid;gap:10px;padding:16px}
    .sto-usage-top{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}
    .sto-total{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}.sto-total strong{font-size:24px;font-weight:800;letter-spacing:-.02em;line-height:1.1}.sto-total span{color:#667085;font-size:13px;font-weight:600}
    .sto-bar{position:relative;display:flex;height:8px;border-radius:4px;background:#f2f4f7;overflow:hidden;min-width:120px}.sto-bar>span{display:block;height:100%}.sto-bar>span+span{box-shadow:inset 1px 0 0 rgba(255,255,255,.7)}
    .sto-bar-limit{position:absolute;top:0;bottom:0;width:2px;background:#101828}
    .sto-meta{display:flex;gap:6px;color:#667085;font-size:12px;font-weight:600;flex-wrap:wrap}.sto-over{color:#b42318}
    .sto-cost{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:6px -16px -16px;border-top:1px solid #eaecf0}
    .sto-cost>div{padding:12px 16px;border-left:1px solid #eaecf0;display:grid;gap:2px;min-width:0}.sto-cost>div:first-child{border-left:0}
    .sto-cost small{color:#667085;font-size:12px}.sto-cost strong{font-size:15px;font-weight:700;overflow-wrap:anywhere}.sto-cost span{color:#667085;font-size:12px}
    .sto-card-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid #eaecf0}
    .sto-card-head h4{margin:0;font-size:14px;font-weight:700}
    .sto-breakdown>ul{list-style:none;margin:0;padding:0 16px;display:grid}
    .sto-breakdown>ul>li{display:grid;grid-template-columns:10px minmax(130px,1.2fr) minmax(80px,2fr) 84px 44px;align-items:center;gap:12px;min-height:44px;padding:6px 0;border-bottom:1px solid #f2f4f7}
    .sto-breakdown>ul>li:last-child{border-bottom:0}
    .sto-swatch{width:10px;height:10px;border-radius:3px}
    .sto-cat{display:grid;min-width:0}.sto-cat strong{font-size:13px;font-weight:600}.sto-cat small{color:#667085;font-size:11px}
    .sto-cat-bar{height:6px;border-radius:3px;background:#f2f4f7;overflow:hidden}.sto-cat-bar>span{display:block;height:100%;border-radius:3px}
    .sto-cat-size{text-align:right;font-weight:600;font-size:13px;font-variant-numeric:tabular-nums}.sto-cat-pct{text-align:right;color:#667085;font-size:12px;font-variant-numeric:tabular-nums}
    .sto-sources{padding:10px 16px;border-top:1px solid #eaecf0}.sto-sources summary{cursor:pointer;font-size:12px;font-weight:600;color:#475467}
    .sto-sources ul{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:2px}.sto-sources li{display:flex;justify-content:space-between;gap:12px;font-size:12px;color:#475467;padding:3px 0}
    .sto-warn{margin:0;padding:10px 16px;border-top:1px solid #eaecf0;background:#fffaeb;color:#b54708;font-size:12px;font-weight:600}.sto-note{color:#98a2b3;font-size:12px}
    .sto-error{color:#b42318;font-weight:600;font-size:13px}
    .sto-trash{padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.sto-trash strong{display:block;font-size:14px;font-weight:700}.sto-trash span{display:block;margin-top:2px;color:#667085;font-size:12px}
    .sto-strip{display:grid;grid-template-columns:minmax(0,auto) minmax(120px,1fr) auto;align-items:center;gap:16px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:10px 12px 10px 16px;margin:0 0 16px}
    .sto-strip-text{display:grid;gap:1px}.sto-strip-text strong{font-size:13px;font-weight:700}.sto-strip-text span{font-size:12px;color:#667085}
    @container (max-width:640px){.sto-cost{grid-template-columns:1fr}.sto-cost>div{border-left:0;border-top:1px solid #eaecf0}.sto-cost>div:first-child{border-top:0}.sto-breakdown>ul>li{grid-template-columns:10px minmax(0,1fr) 76px 40px}.sto-cat-bar{display:none}.sto-strip{grid-template-columns:1fr}.sto-head .sto-btn{width:100%}.sto-trash .sto-actions{width:100%}.sto-trash .sto-btn{flex:1}}
    #csPaneBilling{container-type:inline-size}
  `);
    }
    async function refreshBillingStorageStrip(){
      storageStyles();
      try { renderBillingStorageStrip(await loadStorageSummary(false)); } catch (_) { renderBillingStorageStrip(null); }
    }
    async function renderStorage(options = {}){
      if (!paneStorage) return;
      storageStyles();
      const purchasableFlag = purchasableStorageEnabled() || window.FirstMatePlatformBilling?.configured('platform','purchasable_storage');
      if (!paneStorage.querySelector('.sto')) paneStorage.innerHTML = `<div class="sto"><p class="cs-note">${storageHtml('bst_loading', 'Measuring storage…')}</p></div>`;
      let summary = null;
      try { summary = await loadStorageSummary(options.fresh === true); }
      catch (error) {
        paneStorage.innerHTML = `<div class="sto"><div class="sto-error">${storageHtml('bst_load_error', 'Storage could not be measured.')} ${escapeHtml(error?.message || '')}</div><div><button class="sto-btn" type="button" data-storage-retry><i class="fas fa-rotate"></i> ${storageHtml('bst_retry', 'Try again')}</button></div></div>`;
        paneStorage.querySelector('[data-storage-retry]')?.addEventListener('click', () => renderStorage({ fresh:true }));
        return;
      }
      const used = Number(summary.used_bytes || 0);
      const limit = Number(summary.allowance_bytes || 0);
      const pctRaw = limit > 0 ? (used / limit) * 100 : 0;
      const pctText = pctRaw.toFixed(pctRaw >= 10 ? 0 : 1);
      const purchasable = summary.purchasable && purchasableFlag;
      const money = (minor) => storageMoney(minor, summary.currency, summary.minor_digits);
      const categories = summary.categories.slice().sort((a, b) => b.bytes - a.bytes);
      const failed = summary.sources.filter((source) => source.error);
      const color = (id) => STORAGE_CATEGORY_COLORS[id] || '#98a2b3';
      const share = (bytes) => used > 0 ? (bytes / used) * 100 : 0;
      const plan = summary.plan;
      const planDetail = plan
        ? `${formatStorageBytes(plan.storage_bytes)} · ${money(plan.monthly_cents)}${storageText('bst_per_month', ' / month')}${plan.ends_at ? ` · ${storageText('bst_ends', 'ends')} ${new Date(plan.ends_at).toLocaleDateString()}` : ''}`
        : storageText('bst_no_plan_detail', 'Only free storage');
      const remaining = summary.over_bytes > 0
        ? `<span class="sto-over">${escapeHtml(storageText('bst_over', `${formatStorageBytes(summary.over_bytes)} over your storage`, { over:formatStorageBytes(summary.over_bytes) }))}</span>`
        : `<span>${escapeHtml(storageText('bst_available', `${formatStorageBytes(summary.available_bytes)} available`, { available:formatStorageBytes(summary.available_bytes) }))}</span>`;
      const rows = categories.map((c) => {
        const pct = share(c.bytes);
        const items = c.count ? storageText('bst_items', `${c.count.toLocaleString()} items`, { count:c.count.toLocaleString() }) : '';
        return `<li><span class="sto-swatch" style="background:${color(c.id)}"></span><span class="sto-cat"><strong>${storageHtml('bst_cat_' + c.id, c.label)}</strong><small>${escapeHtml(items)}</small></span><span class="sto-cat-bar"><span style="width:${String(pct)}%;background:${color(c.id)}"></span></span><span class="sto-cat-size">${escapeHtml(formatStorageBytes(c.bytes))}</span><span class="sto-cat-pct">${escapeHtml(`${pct.toFixed(pct >= 10 || pct === 0 ? 0 : 1)}%`)}</span></li>`;
      }).join('');
      const sources = summary.sources.map((source) => `<li><span>${escapeHtml(source.label)}</span><span>${source.error ? `<em>${storageHtml('bst_not_measured', 'Not measured')}</em>` : escapeHtml(formatStorageBytes(source.bytes))}</span></li>`).join('');
      paneStorage.innerHTML = `
        <div class="sto">
          <header class="sto-head">
            <div><h3>${storageHtml('bst_storage', 'Storage')}</h3><p>${storageHtml('bst_intro', 'Everything your organization stores: photos, videos, recordings, documents and records.')}</p></div>
            ${purchasable ? `<button class="sto-btn primary" id="storageBuy" type="button"><i class="fas fa-plus"></i> ${storageHtml('bst_get_more', 'Get more storage')}</button>` : ''}
          </header>
          <section class="sto-card sto-usage">
            <div class="sto-usage-top">
              <div class="sto-total"><strong>${escapeHtml(formatStorageBytes(used))}</strong><span>${escapeHtml(storageText('bst_of_limit', `of ${formatStorageBytes(limit)}`, { limit:formatStorageBytes(limit) }))}</span></div>
              <div class="sto-meta"><span>${escapeHtml(storageText('bst_pct_used', `${pctText}% used`, { pct:pctText }))}</span><span aria-hidden="true">·</span>${remaining}</div>
            </div>
            ${storageBar(summary)}
            <div class="sto-cost" role="group" aria-label="${storageHtml('bst_cost_label', 'What storage costs')}">
              <div><small>${storageHtml('bst_free_included', 'Free storage')}</small><strong>${escapeHtml(formatStorageBytes(summary.free_bytes))}</strong><span>${storageHtml('bst_included_every', 'Included with your account')}</span></div>
              <div><small>${storageHtml('bst_plan', 'Storage plan')}</small><strong>${plan ? escapeHtml(plan.name) : storageHtml('bst_no_plan', 'None')}</strong><span>${escapeHtml(planDetail)}</span></div>
              <div><small>${storageHtml('bst_paying', 'You pay for storage')}</small><strong>${escapeHtml(storageCostText(summary))}</strong><span>${summary.monthly_cents > 0 ? storageHtml('bst_billed_monthly', 'Billed monthly') : storageHtml('bst_within_free', 'Within your free storage')}</span></div>
            </div>
          </section>
          <section class="sto-card sto-breakdown">
            <div class="sto-card-head"><h4>${storageHtml('bst_breakdown', 'What is using your storage')}</h4><span class="sto-note">${escapeHtml(storageText('bst_measured', `Measured ${new Date(summary.measured_at).toLocaleString()}`, { at:new Date(summary.measured_at).toLocaleString() }))}</span></div>
            <ul>${rows}</ul>
            ${failed.length ? `<p class="sto-warn">${storageHtml('bst_incomplete_retry', 'Some storage could not be measured just now, so the total may be low.')} <button class="sto-link" type="button" data-storage-retry>${storageHtml('bst_retry', 'Try again')}</button></p>` : ''}
            <details class="sto-sources"><summary>${storageHtml('bst_where', 'Where it is stored')}</summary><ul>${sources}</ul></details>
          </section>
          <section class="sto-card sto-trash">
            <div><strong>${storageHtml('bst_trash', 'Trash')}</strong><span data-storage-trash>${storageHtml('bst_trash_checking', 'Checking…')}</span></div>
            <div class="sto-actions">
              <button class="sto-btn" id="storageOpenTrash" type="button"><i class="fas fa-trash"></i> ${storageHtml('bst_go_trash', 'Go to Trash')}</button>
              <button class="sto-btn danger" id="storageEmptyTrash" type="button" disabled><i class="fas fa-trash-can"></i> ${storageHtml('bst_empty_trash', 'Empty Trash')}</button>
            </div>
          </section>
        </div>
      `;
      paneStorage.querySelector('[data-storage-retry]')?.addEventListener('click', () => renderStorage({ fresh:true }));
      $('#storageBuy', paneStorage)?.addEventListener('click', openStorageCheckoutModal);
      $('#storageOpenTrash', paneStorage)?.addEventListener('click', () => window.Portal?.PhotoFeed?.openTrash?.());
      $('#storageEmptyTrash', paneStorage)?.addEventListener('click', async () => {
        await window.Portal?.PhotoFeed?.emptyTrash?.();
        renderStorage({ fresh:true });
      });
      // Trash is counted from the whole photo feed, which can take a while to load: the summary never waits for it.
      const trashLine = paneStorage.querySelector('[data-storage-trash]');
      const trash = window.Portal?.PhotoFeed?.trashStats
        ? await window.Portal.PhotoFeed.trashStats().catch(() => ({ count: 0, bytes: 0 }))
        : { count: 0, bytes: 0 };
      if (!trashLine?.isConnected) return;
      const trashCount = Number(trash.count || 0);
      trashLine.textContent = storageText('bst_trash_detail', `${trashCount} media item${trashCount === 1 ? '' : 's'} still using ${formatStorageBytes(trash.bytes || 0)}`, { count:trashCount, size:formatStorageBytes(trash.bytes || 0) });
      const emptyTrash = $('#storageEmptyTrash', paneStorage);
      if (emptyTrash) emptyTrash.disabled = !trashCount;
    }
    async function renderScopeTemplates(){
      if (!paneScopeTemplates) return;
      const orgId = currentOrgId();
      const branchId = currentBranchId();
      injectCSS('company_scope_templates', `
        .scope-templates-page{max-width:1120px;margin:0 auto;padding:8px 0 20px;color:#101828}
        .scope-templates-page.scope-template-editor{width:100%;max-width:none;margin:0;min-width:0}
        .scope-basics{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(280px,1fr);gap:36px;align-items:start}.scope-basics textarea{min-height:130px}.scope-icon-field{border:0;padding:0;margin:0;min-width:0}.scope-icon-field legend{font-size:12px;font-weight:750;margin-bottom:12px}.scope-icon-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:8px}.scope-icon-grid button{display:flex;flex-direction:column;align-items:center;gap:8px;padding:12px 5px;border:1px solid #e0e7eb;background:#fff;border-radius:10px;cursor:pointer;color:#62717d;transition:background .15s,border-color .15s}.scope-icon-grid button i{font-size:21px}.scope-icon-grid button span{font-size:10px}.scope-icon-grid button:hover{background:#f3f7f8}.scope-icon-grid button[aria-pressed=true]{color:#177e75;background:#edf8f5;border-color:#177e75}.scope-icon-grid button:focus-visible{outline:3px solid #9dd4ca;outline-offset:2px}.scope-data-bar{display:flex;align-items:center;flex-wrap:wrap;gap:10px 20px;padding:10px 0;border-bottom:1px solid #e3e9ec;font-size:12px;color:#667085;margin-bottom:14px}.scope-data-bar strong{color:#263d47}.scope-editor-main{min-width:0}.scope-board-preview{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(250px,1fr);gap:14px;overflow-x:auto;padding:2px 0 15px;align-items:start}.scope-board-column{border:1px solid #e0e7ea;border-top:3px solid var(--column-color,#177e75);border-radius:11px;background:#f7f9fa;min-width:0;padding:14px}.scope-board-column>header{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:13px}.scope-board-column>header span{font-size:11px;color:#71818b}.scope-board-column p,.scope-board-after{font-size:11px;line-height:1.6;color:#6a7e87;margin:10px 0}.scope-board-after{border-left:2px solid #d3e1e4;padding-left:8px}.scope-board-work{display:grid;gap:8px;margin-top:14px}.scope-board-task{display:flex;align-items:center;gap:9px;text-align:left;background:white;border:1px solid #dfe7e9;border-radius:8px;padding:12px;color:#334e59;font:inherit;font-size:12px;cursor:pointer;transition:border-color .15s,transform .15s}.scope-board-task:hover{border-color:#7fa69f;transform:translateY(-1px)}.scope-board-task span{flex:1}.scope-board-task small{display:block;font-size:10px;color:#7b8790;margin-top:4px}.scope-board-task i:last-child{font-size:9px;color:#8a9ba2}.scope-board-empty{font-size:11px;color:#89969d;padding:10px 0}.scope-board-links{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}.scope-board-option{display:flex;gap:8px;align-items:flex-start;font-size:12px;line-height:1.5;color:#334e59;margin:0 0 12px}.scope-scheduling-settings{max-width:1000px}.scope-json-wrap>label{display:block;font-size:13px;font-weight:750;margin-bottom:8px}.scope-json-wrap textarea{width:100%;min-height:60vh;box-sizing:border-box}.scope-commission-fold>summary{cursor:pointer;padding:15px;font-size:13px;font-weight:750;list-style-position:inside}.scope-commission-fold>summary span{font-size:11px;color:#72828a;font-weight:500;margin-left:14px}.scope-commission-options{border:1px solid #e2e8eb;border-radius:11px;padding:13px}.scope-commission-options>summary{font-size:12px;font-weight:750;cursor:pointer}.scope-commission-options[open]>summary{margin-bottom:14px}.scope-commission-summary{display:flex;gap:14px;align-items:center;font-size:12px;padding:10px 0}.scope-commission-summary label{margin:0}.scope-commission-summary>span{color:#74818b}
        @media(max-width:850px){.scope-basics{grid-template-columns:1fr;gap:24px}}@media(prefers-reduced-motion:reduce){.scope-icon-grid button,.scope-board-task{transition:none;transform:none}}

        .scope-templates-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:18px}
        .scope-templates-head h3{margin:0 0 5px;font-size:22px;font-weight:1000}.scope-templates-head .cs-note{max-width:700px;line-height:1.5}
        .scope-templates-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
        .scope-template-search{position:relative;margin-bottom:12px}.scope-template-search i{position:absolute;left:14px;top:50%;transform:translateY(-50%);color:#98a2b3}.scope-template-search input{width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:12px;padding:12px 14px 12px 40px;font:inherit;font-size:13px;outline:none}.scope-template-search input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.08)}
        .scope-buckets{display:grid;gap:22px}.scope-bucket-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin:4px 0 9px}.scope-bucket-head h4{margin:0;color:#101828;font-size:15px;font-weight:1000}.scope-bucket-head p{margin:3px 0 0;color:#667085;font-size:10px;font-weight:750}.scope-entry-star{color:#f79009;margin-left:6px}.scope-entry-pill{color:#93370d!important;background:#fffaeb!important;border-color:#fedf89!important}.scope-group-empty{border:1px dashed #d0d5dd;border-radius:12px;padding:18px;color:#667085;font-size:11px;font-weight:800}
        .scope-template-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}.scope-template-row{width:100%;box-sizing:border-box;border:1px solid #e4e7ec;border-radius:14px;background:#fff;padding:16px;display:grid;grid-template-columns:46px minmax(0,1fr);align-items:center;gap:13px;text-align:left;cursor:pointer;transition:.15s ease;color:inherit}.scope-template-row:hover{border-color:#c9ced7;box-shadow:0 8px 24px rgba(16,24,40,.07);transform:translateY(-1px)}
        .scope-template-icon{width:46px;height:46px;border-radius:13px;display:grid;place-items:center;background:color-mix(in srgb,var(--scope-color,#667085) 12%,white);color:var(--scope-color,#667085);font-size:17px}.scope-template-row-copy{min-width:0}.scope-template-row-copy strong{display:block;font-size:14px;font-weight:1000}.scope-template-row-copy>span{display:block;color:#667085;font-size:11px;font-weight:750;line-height:1.45;margin-top:4px}.scope-template-meta{grid-column:1/-1;display:flex;align-items:center;gap:7px;justify-content:flex-start}.scope-template-pill{border:1px solid #e4e7ec;border-radius:999px;padding:5px 8px;color:#667085;background:#f9fafb;font-size:10px;font-weight:900;white-space:nowrap}.scope-template-pill.off{color:#b54708;background:#fffaeb;border-color:#fedf89}.scope-template-arrow{margin-left:auto;width:32px;height:32px;border-radius:10px;display:grid;place-items:center;color:#667085;background:#f2f4f7}
        .scope-editor-controls{display:flex;align-items:center;justify-content:flex-end;gap:14px;margin-left:auto}.scope-editor-controls .scope-editor-status{margin:0;font-size:11px}.scope-editor-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding-bottom:16px;border-bottom:1px solid #eaecf0}.scope-editor-title{display:flex;align-items:flex-start;gap:12px}.scope-editor-back{width:38px;height:38px;border:1px solid #d0d5dd;border-radius:11px;background:#fff;color:#344054;cursor:pointer;flex:0 0 auto}.scope-editor-title h3{margin:0;font-size:20px;font-weight:1000}.scope-editor-title p{margin:5px 0 0;color:#667085;font-size:11px;font-weight:800}.scope-editor-status{min-height:18px;color:#667085;font-size:11px;font-weight:850;margin-top:8px;text-align:right}
        .scope-editor-layout{display:grid;grid-template-columns:minmax(0,1fr) 285px;gap:18px;align-items:start;margin-top:18px}.scope-editor-layout.automation{grid-template-columns:minmax(0,1fr)}.scope-editor-main{display:grid;gap:14px}.scope-editor-card{border:1px solid #e4e7ec;border-radius:15px;background:#fff;padding:16px}.scope-editor-card h4{margin:0 0 4px;font-size:14px;font-weight:1000}.scope-editor-card-intro{margin:0 0 14px;color:#667085;font-size:11px;font-weight:750;line-height:1.5}.scope-editor-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.scope-editor-grid .wide{grid-column:1/-1}.scope-editor-grid label{display:grid;gap:6px;color:#344054;font-size:10px;font-weight:1000;text-transform:uppercase;letter-spacing:.25px}.scope-editor-grid input,.scope-editor-grid select,.scope-editor-grid textarea{width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:10px 11px;color:#101828;font:inherit;font-size:12px;outline:none}.scope-editor-grid textarea{min-height:76px;resize:vertical;line-height:1.45}.scope-editor-grid input:focus,.scope-editor-grid select:focus,.scope-editor-grid textarea:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.07)}.scope-color-field{display:grid;grid-template-columns:42px minmax(0,1fr);gap:7px}.scope-color-field input[type=color]{height:38px;padding:3px;cursor:pointer}
        .scope-editor-nav{display:flex;flex-wrap:wrap;gap:5px;width:100%;box-sizing:border-box;border-bottom:1px solid #e4e7ec;margin:6px 0 0;overflow-x:auto}.scope-editor-nav button{border:0;border-bottom:3px solid transparent;background:transparent;padding:10px 13px;color:#667085;font:900 12px/1 inherit;cursor:pointer;white-space:nowrap}.scope-editor-nav button.active{border-bottom-color:var(--primary,#d93025);color:#101828}
        .scope-add-choice{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:16px 0}.scope-add-card{border:1px solid #e4e7ec;border-radius:14px;background:#fff;padding:16px;text-align:left;color:#344054;cursor:pointer}.scope-add-card:hover{border-color:#b2ddff;background:#f5fbff}.scope-add-card i{display:grid;place-items:center;width:38px;height:38px;border-radius:10px;background:#eff8ff;color:#175cd3;margin-bottom:12px}.scope-add-card strong{display:block;font-size:13px}.scope-add-card span{display:block;margin-top:4px;color:#667085;font-size:10.5px;line-height:1.45}.scope-library-list{display:grid;gap:9px}.scope-library-row{display:grid;grid-template-columns:42px minmax(0,1fr) auto;gap:11px;align-items:center;border:1px solid #e4e7ec;border-radius:12px;padding:12px;background:#fff}.scope-create-form{display:grid;gap:12px;max-width:680px}.scope-automation-host{min-height:520px}.scope-automation-host .au-root{min-height:520px}.scope-automation-host .au-workspace{margin-top:0}
        .scope-library-hero{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px;align-items:center;border:1px solid #b2ddff;border-radius:16px;background:linear-gradient(135deg,#eff8ff,#fff);padding:18px;margin-bottom:18px}.scope-library-hero h4{margin:0 0 4px;font-size:16px}.scope-library-hero p{margin:0;color:#475467;font-size:11px;font-weight:750;line-height:1.5}.scope-library-section{display:grid;gap:10px;margin-top:18px}.scope-library-section-head{display:flex;align-items:flex-end;justify-content:space-between;gap:10px}.scope-library-section-head h4{margin:0;font-size:15px}.scope-library-section-head p{margin:3px 0 0;color:#667085;font-size:10px;font-weight:750}.scope-library-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(245px,1fr));gap:11px}.scope-library-tile{position:relative;min-height:175px;border:1px solid #e4e7ec;border-radius:15px;background:#fff;padding:15px;display:flex;flex-direction:column;align-items:flex-start;text-align:left;color:#344054;cursor:pointer;transition:.15s}.scope-library-tile:hover{border-color:#84caff;box-shadow:0 8px 24px rgba(16,24,40,.08);transform:translateY(-1px)}.scope-library-tile-icon{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;color:var(--scope-color,#667085);background:color-mix(in srgb,var(--scope-color,#667085) 12%,white);font-size:16px}.scope-library-tile h5{margin:12px 0 4px;color:#101828;font-size:13px;font-weight:1000}.scope-library-tile p{margin:0;color:#667085;font-size:10px;font-weight:750;line-height:1.45}.scope-library-tile-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:12px}.scope-library-badge{border-radius:999px;background:#f2f4f7;color:#475467;padding:4px 7px;font-size:9px;font-weight:950}.scope-library-badge.installed{background:#ecfdf3;color:#067647}.scope-library-badge.suggested{background:#fffaeb;color:#b54708}.scope-create-review{display:grid;grid-template-columns:minmax(0,1fr) 270px;gap:12px;align-items:start;margin-top:18px}.scope-create-summary{position:sticky;top:10px;border:1px solid #e4e7ec;border-radius:15px;background:#f9fafb;padding:15px}.scope-create-summary-icon{width:50px;height:50px;border-radius:14px;display:grid;place-items:center;color:var(--scope-color,#667085);background:color-mix(in srgb,var(--scope-color,#667085) 12%,white);font-size:19px}.scope-create-summary h4{margin:12px 0 4px}.scope-create-summary p{margin:0;color:#667085;font-size:10px;font-weight:750;line-height:1.5}.scope-create-summary ul{margin:13px 0 0;padding:12px 0 0 17px;border-top:1px solid #e4e7ec;color:#475467;font-size:10px;font-weight:800;line-height:1.7}
        .scope-commission-library{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.scope-commission-preset{border:1px solid #e4e7ec;border-radius:11px;background:#f9fafb;padding:11px;text-align:left;color:#344054;cursor:pointer}.scope-commission-preset:hover{border-color:#b2ddff;background:#eff8ff}.scope-commission-preset strong{display:block;font-size:11px}.scope-commission-preset span{display:block;margin-top:3px;color:#667085;font-size:9px;font-weight:750;line-height:1.4}.scope-commission-rules{display:grid;gap:10px}.scope-commission-rule{border:1px solid #e4e7ec;border-radius:12px;background:#fff;overflow:hidden}.scope-commission-rule-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 12px;background:#f9fafb;border-bottom:1px solid #eaecf0}.scope-commission-rule-head strong{font-size:12px}.scope-commission-rule-body{padding:12px}.scope-commission-code{min-height:300px!important;background:#101828!important;color:#d1fadf!important;font:11px/1.55 Consolas,Monaco,monospace!important;tab-size:2}.scope-commission-check{display:flex!important;grid-column:1/-1;grid-template-columns:auto 1fr!important;align-items:center;justify-content:flex-start;gap:8px!important;text-transform:none!important}.scope-commission-check input{width:auto!important}.scope-commission-warning{border:1px solid #fedf89;border-radius:10px;background:#fffaeb;color:#93370d;padding:10px 11px;font-size:10px;font-weight:800;line-height:1.45}.scope-commission-empty{border:1px dashed #d0d5dd;border-radius:11px;padding:24px;text-align:center;color:#667085;font-size:11px;font-weight:800}.scope-commission-role-list,.scope-installment-list{display:grid;gap:8px}.scope-commission-role,.scope-installment{display:grid;grid-template-columns:minmax(180px,1fr) minmax(220px,1.4fr) auto;gap:8px;align-items:end;border:1px solid #eaecf0;border-radius:10px;background:#f9fafb;padding:10px}.scope-commission-role label,.scope-installment label{display:grid;gap:5px;color:#667085;font-size:9px;font-weight:950;text-transform:uppercase}.scope-commission-role-add{display:grid;grid-template-columns:minmax(200px,1fr) auto;gap:8px;margin-top:10px}.scope-installment{grid-template-columns:minmax(180px,1.4fr) 100px minmax(180px,1fr) 135px auto}.scope-installment-note{grid-column:1/-1;color:#667085;font-size:9px;font-weight:750}
        .scope-structure-list{display:grid;gap:8px}.scope-structure-item{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:10px;align-items:center;border:1px solid #eaecf0;border-radius:11px;padding:10px;background:#f9fafb}.scope-structure-item i{width:34px;height:34px;border-radius:9px;background:#fff;border:1px solid #eaecf0;display:grid;place-items:center;color:#667085}.scope-structure-item strong{display:block;font-size:12px}.scope-structure-item span{display:block;font-size:10px;color:#667085;font-weight:800;margin-top:2px}.scope-structure-item b{font-size:17px;color:#344054}
        .scope-checklist-assignments{display:grid;gap:9px}.scope-checklist-assignment{border:1px solid #eaecf0;border-radius:12px;background:#f9fafb;padding:11px}.scope-checklist-assignment-head{display:flex;align-items:flex-start;gap:9px;margin-bottom:10px}.scope-checklist-assignment-head i{width:30px;height:30px;border:1px solid #eaecf0;border-radius:9px;background:#fff;color:#667085;display:grid;place-items:center;flex:0 0 auto}.scope-checklist-assignment-head strong{display:block;font-size:12px}.scope-checklist-assignment-head span{display:block;margin-top:2px;color:#667085;font-size:10px;font-weight:750;line-height:1.4}.scope-checklist-assignment .scope-editor-grid{gap:8px}.scope-checklist-assignment-note{margin:9px 0 0;color:#667085;font-size:9px;font-weight:750;line-height:1.45}.scope-checklist-switches{display:grid;gap:7px;margin-top:10px;padding-top:10px;border-top:1px solid #e4e7ec}.scope-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;padding:9px 10px}.scope-toggle-row strong{display:block;color:#344054;font-size:10px}.scope-toggle-row small{display:block;margin-top:2px;color:#667085;font-size:9px;font-weight:750;line-height:1.4}.scope-switch{width:38px;height:22px;flex:none;border:0;border-radius:999px;background:#d0d5dd;padding:3px;cursor:pointer}.scope-switch:before{content:"";display:block;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.24);transition:transform .18s}.scope-switch.on{background:#12b76a}.scope-switch.on:before{transform:translateX(16px)}.scope-switch:disabled{opacity:.42;cursor:not-allowed}.scope-voice-mode{display:flex;border:1px solid #d0d5dd;border-radius:8px;padding:2px;background:#f8fafc}.scope-voice-mode button{border:0;border-radius:6px;background:transparent;color:#667085;padding:5px 7px;font:inherit;font-size:8px;font-weight:950;cursor:pointer}.scope-voice-mode button.on{background:#fff;color:#101828;box-shadow:0 1px 3px rgba(16,24,40,.12)}
        .scope-editor-side{display:grid;gap:12px;position:sticky;top:10px}.scope-editor-note{border:1px solid #b2ddff;background:#eff8ff;border-radius:13px;padding:13px;color:#175cd3;font-size:11px;font-weight:800;line-height:1.5}.scope-editor-note strong{display:block;margin-bottom:4px;color:#1849a9}.scope-editor-danger{border-top:1px solid #eaecf0;padding-top:12px}.scope-json-toggle{width:100%;border:0;background:transparent;padding:0;display:flex;align-items:center;justify-content:space-between;color:#101828;font:inherit;font-size:13px;font-weight:1000;cursor:pointer;text-align:left}.scope-json-wrap{margin-top:12px}.scope-json-wrap textarea{width:100%;min-height:390px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:11px;padding:12px;background:#101828;color:#d1fadf;font:11px/1.55 Consolas,Monaco,monospace;tab-size:2;resize:vertical}.scope-json-state{margin-top:7px;font-size:10px;font-weight:850;color:#667085}.scope-json-state.bad{color:#b42318}
        .scope-empty{border:1px dashed #d0d5dd;border-radius:14px;padding:44px 20px;text-align:center;color:#667085;font-size:12px;font-weight:800}
        .scope-advanced{display:grid;gap:18px}.scope-advanced-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}.scope-bucket-editor{display:grid;gap:9px}.scope-bucket-edit{display:grid;grid-template-columns:minmax(140px,.8fr) minmax(180px,1.3fr) auto;gap:8px;align-items:end;border:1px solid #eaecf0;border-radius:11px;background:#f9fafb;padding:10px}.scope-bucket-edit label,.scope-routing-field{display:grid;gap:5px;color:#667085;font-size:9px;font-weight:950;text-transform:uppercase}.scope-bucket-edit input,.scope-routing-field input,.scope-routing-field select{width:100%;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:9px;background:#fff;padding:9px 10px;color:#101828;font:inherit;font-size:11px}.scope-assignment-list{display:grid;gap:7px}.scope-assignment-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(170px,.65fr);gap:9px;align-items:center;border-bottom:1px solid #eaecf0;padding:7px 0}.scope-assignment-row strong{font-size:11px}.scope-assignment-row select{border:1px solid #d0d5dd;border-radius:9px;padding:8px;background:#fff;font:inherit;font-size:11px}.scope-routing-mode{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.scope-routing-mode button{border:1px solid #d0d5dd;border-radius:11px;background:#fff;padding:12px;text-align:left;color:#344054;cursor:pointer}.scope-routing-mode button.on{border-color:#84caff;background:#eff8ff;color:#175cd3}.scope-routing-mode strong,.scope-routing-mode span{display:block}.scope-routing-mode strong{font-size:11px}.scope-routing-mode span{font-size:9px;line-height:1.4;margin-top:3px}.scope-routing-rules{display:grid;gap:10px;margin-top:12px}.scope-routing-rule{border:1px solid #e4e7ec;border-radius:12px;padding:11px;background:#fff}.scope-routing-rule-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(170px,.7fr) auto;gap:8px;align-items:end}.scope-formula-conditions{display:grid;gap:7px;margin-top:9px}.scope-formula-condition{display:grid;grid-template-columns:minmax(130px,1fr) 130px minmax(120px,.8fr) auto;gap:7px;align-items:end}.scope-routing-note{border:1px solid #b2ddff;background:#eff8ff;color:#175cd3;border-radius:10px;padding:10px;font-size:10px;font-weight:800;line-height:1.45}
        @media(max-width:850px){.scope-editor-layout,.scope-advanced-grid,.scope-create-review{grid-template-columns:1fr}.scope-editor-side,.scope-create-summary{position:static}.scope-templates-head,.scope-editor-head{flex-direction:column}.scope-templates-actions{justify-content:flex-start}.scope-editor-head .scope-templates-actions{padding-left:50px}.scope-editor-status{text-align:left}}
        @media(max-width:1000px){.scope-installment{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:850px){.scope-commission-library{grid-template-columns:repeat(2,minmax(0,1fr))}}
        @media(max-width:620px){.scope-editor-nav{flex-wrap:nowrap;scrollbar-width:thin}.scope-editor-nav button{flex:0 0 auto}.scope-installment,.scope-commission-role,.scope-commission-role-add{grid-template-columns:minmax(0,1fr)}.scope-commission-summary{flex-wrap:wrap}.scope-commission-fold>summary span{display:block;margin:6px 0 0 16px}}
        @media(max-width:620px){.scope-template-list,.scope-add-choice,.scope-library-grid,.scope-library-hero{grid-template-columns:1fr}.scope-template-row{grid-template-columns:40px minmax(0,1fr)}.scope-template-icon{width:40px;height:40px}.scope-template-meta{grid-column:1/-1;justify-content:flex-start}.scope-template-arrow{display:none}.scope-editor-grid,.scope-commission-library,.scope-routing-mode{grid-template-columns:1fr}.scope-editor-grid .wide{grid-column:auto}.scope-bucket-edit,.scope-routing-rule-head,.scope-formula-condition{grid-template-columns:1fr}}
      `);
      paneScopeTemplates.innerHTML = `<div class="cs-note"><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_ab25d3ca922f21"," Loading project scopes...") ?? " Loading project scopes...")}</div>`;
      if (!orgId || !window.PlatformAPI?.scopes?.list || !window.PlatformAPI?.scopes?.save) {
        paneScopeTemplates.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_7f1ebb67080316","Project Scopes API is unavailable.") ?? "Project Scopes API is unavailable.")}</div>`;
        return;
      }
      const scopeDepartmentResult = await window.PlatformAPI?.workforce?.departments?.(orgId).catch(() => null);
      const scopeDepartmentLabel = scopeDepartmentResult?.catalog?.terminology?.department?.plural || 'Departments';
      const scopeDepartments = (scopeDepartmentResult?.catalog?.departments || []).filter(department => department.status !== 'archived');
      const departmentChecks = (ids, attr) => scopeDepartments.map(department => `<label style="display:flex;align-items:center;gap:8px;font-weight:400"><input type="checkbox" ${attr} value="${escapeHtml(department.id)}" ${(ids || []).includes(department.id) ? 'checked' : ''}>${escapeHtml(department.label)}</label>`).join('');
      let templates = [];
      let libraryTemplates = [];
      let selectedId = readSettingsRoute().settingsEntity.replace(/^scope:/, '');
      let query = '';
      let libraryQuery = '';
      let newScopeDraft = null;
      let scopeFlags = {};
      let scopeFlagsRevision = 0;
      let routingConfig = { schema_version:2, default_template_id:'sales_pipeline', routing_mode:'default', rules:[], buckets:[] };
      let scopeCategories = { categories:[] };
      let routingRevision = 0;
      let dirty = false;
      let scopeEditRevision = 0;
      let scopeSaveTimer = null;
      let scopeSavePromise = null;
      let scopeSaveStatus = 'All changes saved';
      let editorSection = ['details', 'boards', 'scheduling', 'developer', 'automations', 'todos', 'checklists', 'documents', 'materials', 'events', 'notifications', 'communications', 'resources', 'fields', 'calls', 'transitions', 'workflows', 'portal', 'payments', 'other', 'assistant'].includes(readSettingsRoute().scopeTemplateView) ? readSettingsRoute().scopeTemplateView : 'details';
      let draftDefinition = null;
      let artifactHandle = null;
      const definitionFor = (template) => ({ ...(template?.definition && typeof template.definition === 'object' ? template.definition : {}), id:template?.id, name:template?.name, description:template?.description || '', details:template?.details || '', color:template?.color || '', icon:template?.icon || '', status:template?.status || 'active', sort_order:Number(template?.sort_order || 0) });
      const walkNodes = (nodes, stats = { nodes:0, todos:0, groups:0 }) => {
        (Array.isArray(nodes) ? nodes : []).forEach((node) => { stats.nodes += 1; if (node?.actionable === true) stats.todos += 1; else stats.groups += 1; walkNodes(node?.children, stats); });
        return stats;
      };
      const templateStats = (template) => {
        const definition = definitionFor(template);
        const work = walkNodes(definition?.work_plan?.root_nodes);
        const fields = Array.isArray(definition.fields) ? definition.fields.length : 0;
        const resourceLists = Array.isArray(definition?.resources?.lists) ? definition.resources.lists.length : (Array.isArray(definition?.materials?.lists) ? definition.materials.lists.length : 0);
        return { ...work, fields, resourceLists };
      };
      const safeColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || '').trim()) ? String(value).trim() : '#667085';
      const iconClass = (value) => {
        const icon = String(value || 'fa-layer-group').trim().replace(/^fas?\s+/, '');
        return /^fa-[a-z0-9-]+$/i.test(icon) ? icon : 'fa-layer-group';
      };
      const enabledScope = (template) => template?.status !== 'archived' && template?.enabled !== false;
      const routeToScope = (templateId, section = 'details', history = 'push') => {
        selectedId = templateId || '';
        editorSection = section;
        if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'editor', settingsEntity:selectedId ? `scope:${selectedId}` : '', scopeTemplateView:section }, { history, source:'project-scope', ownedKeys:['settingsView','settingsEntity','scopeTemplateView'] });
      };
      const saveScopeAvailability = async (templateId, enabled) => {
        if (!enabled && templateId === routingConfig.default_template_id) throw new Error('Choose a different default entry scope in Advanced settings before disabling this scope.');
        const nextFlags = { ...scopeFlags };
        templates.forEach((template) => {
          if (!Object.prototype.hasOwnProperty.call(nextFlags, template.id)) nextFlags[template.id] = template.enabled !== false;
        });
        nextFlags[templateId] = enabled;
        const result = await window.PlatformAPI.scopes.saveFlags(orgId, branchId, { expected_revision:scopeFlagsRevision, flags:nextFlags });
        scopeFlagsRevision = Number(result?.revision ?? result?.configuration?.revision ?? scopeFlagsRevision + 1) || scopeFlagsRevision + 1;
        scopeFlags = workforceObject(result?.flags || result?.configuration?.flags || nextFlags);
        templates = templates.map((template) => template.id === templateId ? { ...template, enabled } : template);
        window.dispatchEvent(new CustomEvent('fm:scope-flags:updated', { detail:{ revision:scopeFlagsRevision, flags:scopeFlags } }));
        window.dispatchEvent(new CustomEvent('fm:scope-templates:updated', { detail:{ scope_flags:scopeFlags } }));
      };
      // A scope's categories (scopes/categories.ts). `sales` is built in: its scopes are opportunities.
      const templateCategories = (template) => (Array.isArray(definitionFor(template).category_ids) ? definitionFor(template).category_ids : []).map((id) => String(id));
      const categoryAssignments = new Map();
      const assignedCategories = (template) => categoryAssignments.get(template.id) || templateCategories(template);
      // In the editor, "no scope yet" (entry "unscoped": the lead is a new lead) is one more destination.
      const UNSCOPED_ENTRY = '__unscoped';
      const normalizeRoutingConfig = (value = {}) => {
        const source = workforceObject(value?.routing || value?.data || value);
        const calls = workforceObject(source.call_leads);
        return {
          schema_version:3,
          default_template_id:source.default_entry === 'unscoped' ? UNSCOPED_ENTRY : workforceText(source.default_template_id, 'sales_pipeline'),
          manual_template_id:workforceText(source.manual_template_id, 'manual'),
          call_leads:{ unknown_numbers:calls.unknown_numbers === 'log' ? 'log' : 'new_lead', known_contacts:calls.known_contacts === 'new_lead' ? 'new_lead' : 'log' },
          max_open_opportunities:Number(source.max_open_opportunities || 0) || 0,
          routing_mode:source.routing_mode === 'formula' ? 'formula' : 'default',
          rules:workforceArray(source.rules).map((rule, index) => ({
            id:workforceText(rule?.id, `intake_rule_${index + 1}`), title:workforceText(rule?.title, `Routing rule ${index + 1}`), enabled:rule?.enabled !== false, template_id:rule?.entry === 'unscoped' ? UNSCOPED_ENTRY : workforceText(rule?.template_id), conditions:workforceObject(rule?.conditions),
            formula:{ match:rule?.formula?.match === 'any' ? 'any' : 'all', conditions:workforceArray(rule?.formula?.conditions).map((condition, conditionIndex) => ({ id:workforceText(condition?.id, `condition_${conditionIndex + 1}`), field:workforceText(condition?.field, condition?.path), operator:workforceText(condition?.operator, 'equals'), value:condition?.value ?? '' })) }
          })),
          buckets:workforceArray(scopeCategories.categories).filter((category) => category?.enabled !== false).map((category, index) => ({ id:workforceText(category?.id), name:workforceText(category?.label), description:'', sort_order:index, builtin:category?.builtin === true }))
        };
      };
      const saveRoutingConfig = async () => {
        const { buckets:_groups, ...edited } = routingConfig;
        const entryOf = (templateId) => templateId === UNSCOPED_ENTRY ? { entry:'unscoped', template_id:'' } : { entry:'scope', template_id:templateId };
        const defaultEntry = entryOf(edited.default_template_id);
        const routingData = {
          ...edited,
          default_entry:defaultEntry.entry,
          default_template_id:defaultEntry.template_id || 'sales_pipeline',
          rules:edited.rules.map((rule) => ({ ...rule, ...entryOf(rule.template_id) }))
        };
        const result = await window.PlatformAPI.scopes.saveRouting(orgId, branchId, { expected_revision:routingRevision, data:routingData });
        routingConfig = normalizeRoutingConfig(result);
        routingRevision = Number(result?.routing?.revision ?? result?.revision ?? routingRevision + 1) || routingRevision + 1;
        window.dispatchEvent(new CustomEvent('fm:intake-routing:updated', { detail:routingConfig }));
      };
      const drawList = () => {
        selectedId = '';
        dirty = false;
        draftDefinition = null;
        const enabled = templates.filter(enabledScope);
        const filtered = enabled.filter((template) => `${template.name || ''} ${template.description || ''} ${template.id || ''}`.toLowerCase().includes(query.toLowerCase()));
        const configuredBuckets = [...routingConfig.buckets].sort((a, b) => a.sort_order - b.sort_order);
        const groups = configuredBuckets.map((bucket) => ({ ...bucket, templates:filtered.filter((template) => templateCategories(template).includes(bucket.id)) }));
        const ungrouped = filtered.filter((template) => !templateCategories(template).some((id) => configuredBuckets.some((bucket) => bucket.id === id)));
        if (ungrouped.length) groups.push({ id:'__ungrouped', name:'Other Scopes', description:(globalThis.PlatformLanguage?.text("settings","m_296a9a745cec3f","Enabled scopes that have not been assigned to a group.") ?? "Enabled scopes that have not been assigned to a group."), templates:ungrouped });
        const scopeCard = (template) => { const stats = templateStats(template); const entry = template.id === routingConfig.default_template_id; return `<button class="scope-template-row" type="button" data-scope-open="${String(escapeHtml(template.id))}" style="--scope-color:${String(escapeHtml(safeColor(template.color)))}"><span class="scope-template-icon"><i class="fas ${String(escapeHtml(iconClass(template.icon)))}"></i></span><span class="scope-template-row-copy"><strong>${String(escapeHtml(template.name || template.id))}${String(entry ? `<i class="fas fa-star scope-entry-star" title="${(globalThis.PlatformLanguage?.htmlText("settings","m_22b23eeb11de02","Default entry scope") ?? "Default entry scope")}"></i>` : '')}</strong><span>${String(escapeHtml(template.description || 'No description yet'))}</span></span><span class="scope-template-meta">${String(entry ? `<span class="scope-template-pill scope-entry-pill">${(globalThis.PlatformLanguage?.htmlText("settings","m_8ce59f5a5ea286","New lead fallback") ?? "New lead fallback")}</span>` : `<span class="scope-template-pill">${(globalThis.PlatformLanguage?.htmlText("settings","m_c2148f600b3d3b","Enabled") ?? "Enabled")}</span>`)}<span class="scope-template-pill">v${String(escapeHtml(String(template.version || template.current_version || 1)))}</span><span class="scope-template-pill">${((v8,v9) => globalThis.PlatformLanguage?.htmlText("settings","m_9d2087adeb7185",`${v8} to-do${v9}`,{v8,v9}) ?? `${v8} to-do${v9}`)(stats.todos,stats.todos === 1 ? '' : 's')}</span><span class="scope-template-arrow"><i class="fas fa-chevron-right"></i></span></span></button>`; };
        paneScopeTemplates.innerHTML = `<div class="scope-templates-page">
          <header class="scope-templates-head"><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_7932b921135406","Project Scopes") ?? "Project Scopes")}</h3><div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_cc9fbcdab7dcf0","Choose a scope to configure everything specific to that kind of project. Groups and new-lead routing are configurable by branch.") ?? "Choose a scope to configure everything specific to that kind of project. Groups and new-lead routing are configurable by branch.")}</div></div><div class="scope-templates-actions"><button class="cs-btn ghost" type="button" data-scope-advanced><i class="fas fa-sliders"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_cc53f80c48fa4b"," Advanced") ?? " Advanced")}</button><button class="cs-btn ghost" type="button" data-scope-refresh><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4f524800833039"," Refresh") ?? " Refresh")}</button><button class="cs-btn primary" type="button" data-scope-add><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_74bc5bc92a0cce"," Add Project Scope") ?? " Add Project Scope")}</button></div></header>
          <div class="scope-template-search"><i class="fas fa-magnifying-glass"></i><input type="search" placeholder="${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_ee23e92243ae56",`Search ${v0} enabled scope${v1}…`,{v0,v1}) ?? `Search ${v0} enabled scope${v1}…`)(enabled.length,enabled.length === 1 ? '' : 's')}" value="${String(escapeHtml(query))}" data-scope-search></div>
          <div class="scope-buckets">${String(groups.map((group) => `<section><div class="scope-bucket-head"><div><h4>${escapeHtml(group.name)}</h4>${group.description ? `<p>${escapeHtml(group.description)}</p>` : ''}</div><span class="scope-template-pill">${((v2,v3) => globalThis.PlatformLanguage?.htmlText("settings","m_37a3ec57dec673",`${v2} scope${v3}`,{v2,v3}) ?? `${v2} scope${v3}`)(group.templates.length,group.templates.length === 1 ? '' : 's')}</span></div><div class="scope-template-list">${group.templates.map(scopeCard).join('') || `<div class="scope-group-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_924bb8d0a06645","No matching scopes in this group.") ?? "No matching scopes in this group.")}</div>`}</div></section>`).join('') || `<div class="scope-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_d6fb906e8a70fc","No enabled project scopes match this search. Add one from the library or create one from scratch.") ?? "No enabled project scopes match this search. Add one from the library or create one from scratch.")}</div>`)}</div>
        </div>`;
        paneScopeTemplates.querySelector('[data-scope-search]')?.addEventListener('input', (event) => { query = event.currentTarget.value || ''; drawList(); paneScopeTemplates.querySelector('[data-scope-search]')?.focus(); });
        paneScopeTemplates.querySelectorAll('[data-scope-open]').forEach((button) => button.addEventListener('click', () => {
          selectedId = button.dataset.scopeOpen || '';
          routeToScope(selectedId, 'details');
          draftDefinition = definitionFor(templates.find((item) => item.id === selectedId));
          drawEditor();
        }));
        paneScopeTemplates.querySelector('[data-scope-refresh]')?.addEventListener('click', () => load(true));
        paneScopeTemplates.querySelector('[data-scope-advanced]')?.addEventListener('click', () => {
          if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'advanced', settingsEntity:'', scopeTemplateView:'' }, { history:'push', source:'project-scopes-advanced', ownedKeys:['settingsView','settingsEntity','scopeTemplateView'] });
          drawAdvanced();
        });
        paneScopeTemplates.querySelector('[data-scope-add]')?.addEventListener('click', () => {
          if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'library', settingsEntity:'', scopeTemplateView:'' }, { history:'push', source:'project-scope-library', ownedKeys:['settingsView'] });
          drawAddScope();
        });
      };
      const drawAdvanced = (statusText = '') => {
        const enabled = templates.filter(enabledScope);
        const optionList = (selected = '') => enabled.map((template) => `<option value="${escapeHtml(template.id)}" ${template.id === selected ? 'selected' : ''}>${escapeHtml(template.name || template.id)}</option>`).join('');
        const entryOptionList = (selected = '') => `<option value="${UNSCOPED_ENTRY}" ${selected === UNSCOPED_ENTRY ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","routing_unscoped","No scope yet (a new lead)") ?? "No scope yet (a new lead)")}</option>${optionList(selected)}`;
        const operatorOptions = (selected) => [['equals','Equals'],['not_equals','Does not equal'],['contains','Contains'],['in','Is one of (comma-separated)'],['is_present','Is present'],['is_missing','Is missing']].map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
        paneScopeTemplates.innerHTML = `<div class="scope-templates-page scope-advanced">
          <header class="scope-editor-head"><div class="scope-editor-title"><button class="scope-editor-back" type="button" data-scope-advanced-back aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_659a1740710975","Back to project scopes") ?? "Back to project scopes")}"><i class="fas fa-arrow-left"></i></button><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_2d0c49323fa962","Advanced Project Scope Settings") ?? "Advanced Project Scope Settings")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_08c02022421901","Configure how scopes are grouped and where every new project begins.") ?? "Configure how scopes are grouped and where every new project begins.")}</p></div></div><div><div class="scope-templates-actions"><button class="cs-btn primary" type="button" data-scope-advanced-save><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_23fcdd1fb5e601"," Save Settings") ?? " Save Settings")}</button></div><div class="scope-editor-status" data-scope-advanced-status>${String(escapeHtml(statusText))}</div></div></header>
          <div class="scope-advanced-grid">
            <section class="scope-editor-card"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_661908ada0402d","Scope groups") ?? "Scope groups")}</h4><p class="scope-editor-card-intro">Categories group the Project Scopes page and say what a scope is for. Sales and Intake are built in: a project in a sales scope is an opportunity, and an intake scope runs before a lead has a scope and is never a board.</p><div class="scope-bucket-editor">${String(routingConfig.buckets.map((bucket, index) => `<div class="scope-bucket-edit" data-scope-bucket="${index}"><label>Name<input value="${escapeHtml(bucket.name)}" data-bucket-field="name"></label>${bucket.builtin ? `<span class="scope-template-pill">Built in</span>` : `<button class="cs-btn ghost" type="button" data-bucket-remove="${index}" aria-label="Remove category"><i class="fas fa-trash"></i></button>`}</div>`).join(''))}</div><button class="cs-btn ghost" type="button" data-bucket-add><i class="fas fa-plus"></i> Add category</button></section>
            <section class="scope-editor-card"><h4>Scope categories</h4><p class="scope-editor-card-intro">A scope can be in any number of categories.</p><div class="scope-assignment-list">${String(enabled.map((template) => `<div class="scope-assignment-row"><strong>${escapeHtml(template.name || template.id)}</strong><span>${routingConfig.buckets.map((item) => `<label><input type="checkbox" data-scope-category="${escapeHtml(template.id)}" value="${escapeHtml(item.id)}" ${assignedCategories(template).includes(item.id) ? 'checked' : ''}> ${escapeHtml(item.name)}</label>`).join(' ')}</span></div>`).join(''))}</div></section>
          </div>
          <section class="scope-editor-card"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_2b23e7933b06c5","New project entry behavior") ?? "New project entry behavior")}</h4><p class="scope-editor-card-intro">${(globalThis.PlatformLanguage?.htmlText("settings","routing_intro","A lead starts in a scope, or with no scope yet as a new lead. Choose one entry for every lead, or try ordered field rules first and fall back to the default. A project made by hand always starts a scope.") ?? "A lead starts in a scope, or with no scope yet as a new lead. Choose one entry for every lead, or try ordered field rules first and fall back to the default. A project made by hand always starts a scope.")}</p>
            <div class="scope-editor-grid"><label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_ab67a80962dc24","Default / fallback scope") ?? "Default / fallback scope")}<select data-routing-default>${String(entryOptionList(routingConfig.default_template_id))}</select></label><label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","routing_manual","Projects made by hand start in") ?? "Projects made by hand start in")}<select data-routing-manual>${String(optionList(routingConfig.manual_template_id))}</select></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_unknown","Missed call from an unknown number") ?? "Missed call from an unknown number")}<select data-routing-calls="unknown_numbers"><option value="new_lead" ${routingConfig.call_leads.unknown_numbers === 'new_lead' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_lead","Make it a lead") ?? "Make it a lead")}</option><option value="log" ${routingConfig.call_leads.unknown_numbers === 'log' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_log","Only log the call") ?? "Only log the call")}</option></select></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_known","Missed call from a known contact") ?? "Missed call from a known contact")}<select data-routing-calls="known_contacts"><option value="log" ${routingConfig.call_leads.known_contacts === 'log' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_log","Only log the call") ?? "Only log the call")}</option><option value="new_lead" ${routingConfig.call_leads.known_contacts === 'new_lead' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","routing_calls_lead","Make it a lead") ?? "Make it a lead")}</option></select></label></div>
            <div class="scope-routing-mode"><button type="button" class="${String(routingConfig.routing_mode === 'default' ? 'on' : '')}" data-routing-mode="default"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_b8ea863fbad9e2","Always use the default scope") ?? "Always use the default scope")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_ae5db00adaf400","Every new lead starts in the starred scope.") ?? "Every new lead starts in the starred scope.")}</span></button><button type="button" class="${String(routingConfig.routing_mode === 'formula' ? 'on' : '')}" data-routing-mode="formula"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_3992bec69b7ffc","Determine scope from lead fields") ?? "Determine scope from lead fields")}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_32057ce3fb1039","Try the rules below in order, then fall back to the starred scope.") ?? "Try the rules below in order, then fall back to the starred scope.")}</span></button></div>
            ${String(routingConfig.routing_mode === 'formula' ? `<div class="scope-routing-note"><i class="fas fa-circle-info"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_f4dd8c54ee169c"," Rules run top to bottom. Field paths can target any initial project data, such as ") ?? " Rules run top to bottom. Field paths can target any initial project data, such as ")}<code>${(globalThis.PlatformLanguage?.htmlText("settings","m_27d19ac0b61dab","lead_source.kind") ?? "lead_source.kind")}</code>${(globalThis.PlatformLanguage?.htmlText("settings","m_14fc42a8d9805b"," or ") ?? " or ")}<code>${(globalThis.PlatformLanguage?.htmlText("settings","m_0c8da029db57e0","lead.interest") ?? "lead.interest")}</code>.</div><div class="scope-routing-rules">${routingConfig.rules.map((rule, ruleIndex) => `<article class="scope-routing-rule" data-routing-rule="${ruleIndex}"><div class="scope-routing-rule-head"><label class="scope-routing-field">${(globalThis.PlatformLanguage?.htmlText("settings","m_96ec0f428fd44d","Rule name") ?? "Rule name")}<input value="${escapeHtml(rule.title)}" data-rule-field="title"></label><label class="scope-routing-field">${(globalThis.PlatformLanguage?.htmlText("settings","m_8ea15c3c9b6b15","Send to") ?? "Send to")}<select data-rule-field="template_id">${entryOptionList(rule.template_id)}</select></label><button class="cs-btn ghost" type="button" data-rule-remove="${ruleIndex}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_a87220739b51f5","Remove rule") ?? "Remove rule")}"><i class="fas fa-trash"></i></button></div><label class="scope-routing-field" style="margin-top:8px;max-width:180px">${(globalThis.PlatformLanguage?.htmlText("settings","m_e3fbd46ed1ed15","Match") ?? "Match")}<select data-rule-match><option value="all" ${rule.formula.match !== 'any' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_2850cdd91ef21b","All conditions") ?? "All conditions")}</option><option value="any" ${rule.formula.match === 'any' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_f4f45b054cd13d","Any condition") ?? "Any condition")}</option></select></label><div class="scope-formula-conditions">${rule.formula.conditions.map((condition, conditionIndex) => `<div class="scope-formula-condition" data-rule-condition="${conditionIndex}"><label class="scope-routing-field">${(globalThis.PlatformLanguage?.htmlText("settings","m_ff784893bd09c3","Project field") ?? "Project field")}<input value="${escapeHtml(condition.field)}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_0c8da029db57e0","lead.interest") ?? "lead.interest")}" data-condition-field="field"></label><label class="scope-routing-field">${(globalThis.PlatformLanguage?.htmlText("settings","m_58115ff5785d0b","Operator") ?? "Operator")}<select data-condition-field="operator">${operatorOptions(condition.operator)}</select></label><label class="scope-routing-field">${(globalThis.PlatformLanguage?.htmlText("settings","m_ec6b76d100b0ec","Value") ?? "Value")}<input value="${escapeHtml(condition.value)}" data-condition-field="value" ${['is_present','is_missing'].includes(condition.operator) ? 'disabled' : ''}></label><button class="cs-btn ghost" type="button" data-condition-remove="${ruleIndex}:${conditionIndex}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_8261c51a7fc95c","Remove condition") ?? "Remove condition")}"><i class="fas fa-xmark"></i></button></div>`).join('')}</div><button class="cs-btn ghost" type="button" data-condition-add="${ruleIndex}" style="margin-top:8px"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_42882b0e5b46b3"," Add condition") ?? " Add condition")}</button></article>`).join('') || `<div class="scope-group-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_b2f7a6ae01ecc8","No field rules yet. The fallback scope will be used.") ?? "No field rules yet. The fallback scope will be used.")}</div>`}</div><button class="cs-btn ghost" type="button" data-rule-add style="margin-top:10px"><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_2520371f6ccf3f"," Add routing rule") ?? " Add routing rule")}</button>` : '')}
          </section>
        </div>`;
        const updateStatus = (text) => { const status = paneScopeTemplates.querySelector('[data-scope-advanced-status]'); if (status) status.textContent = text; };
        paneScopeTemplates.querySelector('[data-scope-advanced-back]')?.addEventListener('click', () => {
          if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['settingsView'], { settingsView:null, settingsEntity:null, scopeTemplateView:null }, { source:'project-scopes-advanced-close' });
          drawList();
        });
        paneScopeTemplates.querySelectorAll('[data-scope-bucket]').forEach((row) => row.querySelectorAll('[data-bucket-field]').forEach((input) => input.addEventListener('input', () => { routingConfig.buckets[Number(row.dataset.scopeBucket)][input.dataset.bucketField] = input.value; updateStatus('Unsaved changes'); })));
        paneScopeTemplates.querySelector('[data-bucket-add]')?.addEventListener('click', () => { const id = `category_${Date.now().toString(36)}`; routingConfig.buckets.push({ id, name:'New category', description:'', sort_order:routingConfig.buckets.length, builtin:false }); drawAdvanced('Unsaved changes'); });
        paneScopeTemplates.querySelectorAll('[data-bucket-remove]').forEach((button) => button.addEventListener('click', () => { routingConfig.buckets.splice(Number(button.dataset.bucketRemove), 1); routingConfig.buckets.forEach((bucket, index) => { bucket.sort_order = index; }); drawAdvanced('Unsaved changes'); }));
        paneScopeTemplates.querySelectorAll('[data-scope-category]').forEach((box) => box.addEventListener('change', () => { const template = templates.find((item) => item.id === box.dataset.scopeCategory); if (!template) return; const next = new Set(assignedCategories(template)); if (box.checked) next.add(box.value); else next.delete(box.value); categoryAssignments.set(template.id, [...next]); updateStatus('Unsaved changes'); }));
        paneScopeTemplates.querySelector('[data-routing-default]')?.addEventListener('change', (event) => { routingConfig.default_template_id = event.currentTarget.value; updateStatus('Unsaved changes'); });
        paneScopeTemplates.querySelector('[data-routing-manual]')?.addEventListener('change', (event) => { routingConfig.manual_template_id = event.currentTarget.value; updateStatus('Unsaved changes'); });
        paneScopeTemplates.querySelectorAll('[data-routing-calls]').forEach((select) => select.addEventListener('change', () => { routingConfig.call_leads[select.dataset.routingCalls] = select.value; updateStatus('Unsaved changes'); }));
        paneScopeTemplates.querySelectorAll('[data-routing-mode]').forEach((button) => button.addEventListener('click', () => { routingConfig.routing_mode = button.dataset.routingMode; drawAdvanced('Unsaved changes'); }));
        paneScopeTemplates.querySelectorAll('[data-routing-rule]').forEach((card) => {
          const rule = routingConfig.rules[Number(card.dataset.routingRule)];
          card.querySelectorAll('[data-rule-field]').forEach((input) => input.addEventListener('input', () => { rule[input.dataset.ruleField] = input.value; updateStatus('Unsaved changes'); }));
          card.querySelector('[data-rule-match]')?.addEventListener('change', (event) => { rule.formula.match = event.currentTarget.value; updateStatus('Unsaved changes'); });
          card.querySelectorAll('[data-rule-condition]').forEach((row) => row.querySelectorAll('[data-condition-field]').forEach((input) => input.addEventListener('change', () => { rule.formula.conditions[Number(row.dataset.ruleCondition)][input.dataset.conditionField] = input.value; input.dataset.conditionField === 'operator' ? drawAdvanced('Unsaved changes') : updateStatus('Unsaved changes'); })));
        });
        paneScopeTemplates.querySelectorAll('[data-rule-remove]').forEach((button) => button.addEventListener('click', () => { routingConfig.rules.splice(Number(button.dataset.ruleRemove), 1); drawAdvanced('Unsaved changes'); }));
        paneScopeTemplates.querySelector('[data-rule-add]')?.addEventListener('click', () => { routingConfig.rules.push({ id:`intake_rule_${Date.now().toString(36)}`, title:((v0) => globalThis.PlatformLanguage?.text("settings","m_3dc1d3937aed10",`Routing rule ${v0}`,{v0}) ?? `Routing rule ${v0}`)(routingConfig.rules.length + 1), enabled:true, template_id:routingConfig.default_template_id, conditions:{}, formula:{ match:'all', conditions:[{ id:'condition_1', field:'', operator:'equals', value:'' }] } }); drawAdvanced('Unsaved changes'); });
        paneScopeTemplates.querySelectorAll('[data-condition-add]').forEach((button) => button.addEventListener('click', () => { const conditions = routingConfig.rules[Number(button.dataset.conditionAdd)].formula.conditions; conditions.push({ id:`condition_${Date.now().toString(36)}`, field:'', operator:'equals', value:'' }); drawAdvanced('Unsaved changes'); }));
        paneScopeTemplates.querySelectorAll('[data-condition-remove]').forEach((button) => button.addEventListener('click', () => { const [ruleIndex, conditionIndex] = button.dataset.conditionRemove.split(':').map(Number); routingConfig.rules[ruleIndex].formula.conditions.splice(conditionIndex, 1); drawAdvanced('Unsaved changes'); }));
        paneScopeTemplates.querySelector('[data-scope-advanced-save]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          if (!routingConfig.default_template_id) return updateStatus('Choose a default scope.');
          if (routingConfig.buckets.some((bucket) => !String(bucket.name || '').trim())) return updateStatus('Every category needs a name.');
          if (routingConfig.routing_mode === 'formula' && routingConfig.rules.some((rule) => !rule.template_id || !rule.formula.conditions.length || rule.formula.conditions.some((condition) => !String(condition.field || '').trim()))) return updateStatus('Every routing rule needs a destination and at least one project field.');
          button.disabled = true; updateStatus('Saving…');
          try {
            // The catalog first, so the scopes can name new categories.
            const saved = await window.PlatformAPI.scopes.saveCategories(orgId, { categories:routingConfig.buckets.map((bucket) => ({ id:bucket.id, label:String(bucket.name || '').trim() })) });
            scopeCategories = { categories:workforceArray(saved?.categories) };
            for (const [templateId, categoryIds] of categoryAssignments) {
              const template = templates.find((item) => item.id === templateId);
              if (!template || JSON.stringify([...categoryIds].sort()) === JSON.stringify([...templateCategories(template)].sort())) continue;
              const result = await window.PlatformAPI.scopes.save(orgId, branchId, templateId, { ...definitionFor(template), category_ids:categoryIds, expected_version:Number(template.version || template.current_version || 1) });
              templates = templates.map((item) => item.id === templateId ? (result?.template || { ...item, definition:{ ...definitionFor(item), category_ids:categoryIds } }) : item);
            }
            categoryAssignments.clear();
            await saveRoutingConfig(); showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_ea356928a5049f","Scope groups and new-project routing updated.") ?? "Scope groups and new-project routing updated."), true); drawAdvanced('Saved.'); }
          catch (error) { button.disabled = false; updateStatus(error?.message || 'Could not save project scope settings.'); showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), error?.message || 'Could not save project scope settings.', false); }
        });
      };
      const scopeIdFromName = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'project_scope';
      const scratchScopeDefinition = () => ({ schema_version:1, id:'new_project_scope', category_ids:['production'], name:'New Project Scope', description:'', details:'', color:'#2563eb', icon:'fa-diagram-project', status:'active', proposal:{ piece_types:['new_project_scope'], selectable:true }, fields:[], work_plan:{ title:(globalThis.PlatformLanguage?.text("settings","m_c832d1570fd08f","New Project Scope") ?? "New Project Scope"), terminology:{ phase:'Phase', stage:'Stage', task:'To-do', board:'Board' }, metadata:{ board_color:'#2563eb' }, root_nodes:[{ id:'new_project_scope_phase', title:(globalThis.PlatformLanguage?.text("settings","m_c832d1570fd08f","New Project Scope") ?? "New Project Scope"), terminology_key:'work.phase', completion_mode:'all_children', metadata:{ color:'#2563eb', board_id:'new_project_scope' }, children:[{ id:'newly_sold_stage', title:(globalThis.PlatformLanguage?.text("settings","m_f884e92a83b0a4","Newly sold") ?? "Newly sold"), terminology_key:'work.stage', actionable:true, completion_mode:'manual', metadata:{ color:'#2563eb' } }] }] }, metadata:{ preset:false, created_in:'project_scopes', scratch:true } });
      const beginScopeCreation = (libraryId = 'scratch', history = 'push') => {
        const base = libraryTemplates.find((template) => template.id === libraryId);
        const definition = JSON.parse(JSON.stringify(base?.definition || scratchScopeDefinition()));
        delete definition.expected_version;
        const suggestedName = base ? `${base.name} - Alternate` : definition.name;
        newScopeDraft = {
          library_id:base?.id || 'scratch', library_name:base?.name || 'Create from scratch',
          definition:{ ...definition, name:suggestedName, description:definition.description || '', details:definition.details || '', metadata:{ ...(definition.metadata || {}), preset:false, created_in:'project_scopes', ...(base ? { based_on_preset:base.id, library_template_id:base.id } : {}) } },
          bucket_id:(Array.isArray(definition.category_ids) ? definition.category_ids : []).find((id) => routingConfig.buckets.some((bucket) => bucket.id === id)) || routingConfig.buckets.find((bucket) => !bucket.builtin)?.id || routingConfig.buckets[0]?.id || ''
        };
        if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'create', settingsEntity:`library:${base?.id || 'scratch'}`, scopeTemplateView:'' }, { history, source:'project-scope-create', ownedKeys:['settingsView','settingsEntity','scopeTemplateView'] });
        drawNewScope();
      };
      const drawAddScope = () => {
        newScopeDraft = null;
        const matches = libraryTemplates.filter((template) => `${template.name} ${template.description} ${template.category} ${(template.keywords || []).join(' ')}`.toLowerCase().includes(libraryQuery.toLowerCase()));
        const suggested = matches.filter((template) => template.suggested);
        const remaining = matches.filter((template) => !template.suggested);
        const tile = (template, isSuggested = false) => `<button class="scope-library-tile" type="button" data-library-template="${escapeHtml(template.id)}" style="--scope-color:${escapeHtml(safeColor(template.color))}"><span class="scope-library-tile-icon"><i class="fas ${escapeHtml(iconClass(template.icon))}"></i></span><h5>${escapeHtml(template.name)}</h5><p>${escapeHtml(template.description || 'Start with this scope template and customize it for your organization.')}</p><span class="scope-library-tile-meta">${isSuggested ? `<span class="scope-library-badge suggested">${(globalThis.PlatformLanguage?.htmlText("settings","m_ee7c3c2186e90c","Suggested") ?? "Suggested")}</span>` : ''}<span class="scope-library-badge">${escapeHtml(template.category || ((template.category_ids || []).includes('sales') ? 'Sales' : 'Production'))}</span>${Number(template.enabled_count || 0) ? `<span class="scope-library-badge installed"><i class="fas fa-check"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_41bc0c9fac8e68",` Enabled${v0}`,{v0}) ?? ` Enabled${v0}`)(Number(template.enabled_count) > 1 ? ` · ${Number(template.enabled_count)} versions` : '')}</span>` : Number(template.installed_count || 0) ? `<span class="scope-library-badge">${(globalThis.PlatformLanguage?.htmlText("settings","m_f0a343cccd4ead","Previously added") ?? "Previously added")}</span>` : ''}</span></button>`;
        paneScopeTemplates.innerHTML = `<div class="scope-templates-page"><header class="scope-editor-head"><div class="scope-editor-title"><button class="scope-editor-back" type="button" data-scope-add-back aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_659a1740710975","Back to project scopes") ?? "Back to project scopes")}"><i class="fas fa-arrow-left"></i></button><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_a248ccca7edbcf","Add Project Scope") ?? "Add Project Scope")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_40a9fa7fe1f564","Choose a starting point, customize it, then create a new scope.") ?? "Choose a starting point, customize it, then create a new scope.")}</p></div></div></header>
          <div class="scope-library-hero"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_f7ccb26292f655","Build a scope your way") ?? "Build a scope your way")}</h4><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_e3d16576a7611b","Every library choice creates a separate scope. Existing scopes stay unchanged, even when you start from the same template again.") ?? "Every library choice creates a separate scope. Existing scopes stay unchanged, even when you start from the same template again.")}</p></div><button type="button" class="cs-btn primary" data-library-scratch><i class="fas fa-pen-ruler"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_e3386b8c852a28"," Create from scratch") ?? " Create from scratch")}</button></div>
          <div class="scope-template-search"><i class="fas fa-magnifying-glass"></i><input type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c455be7fce0e37","Search scope templates…") ?? "Search scope templates…")}" value="${String(escapeHtml(libraryQuery))}" data-library-search></div>
          ${String(suggested.length ? `<section class="scope-library-section"><div class="scope-library-section-head"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_26f464891dc563","Suggested for you") ?? "Suggested for you")}</h4><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_f1ada39218659d","Common starting points based on the workflows available to your organization.") ?? "Common starting points based on the workflows available to your organization.")}</p></div></div><div class="scope-library-grid">${suggested.map((template) => tile(template, true)).join('')}</div></section>` : '')}
          ${String(remaining.length ? `<section class="scope-library-section"><div class="scope-library-section-head"><div><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_2e9f0ba3103b8b","All templates") ?? "All templates")}</h4><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_44a5ff56b668ac","Use any template as a base, whether or not you already have a version enabled.") ?? "Use any template as a base, whether or not you already have a version enabled.")}</p></div><span class="scope-template-pill">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_6816641c8be5cb",`${v0} template${v1}`,{v0,v1}) ?? `${v0} template${v1}`)(remaining.length,remaining.length === 1 ? '' : 's')}</span></div><div class="scope-library-grid">${remaining.map((template) => tile(template)).join('')}</div></section>` : '')}
          ${String(!matches.length ? `<div class="scope-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_7b6c48a953be29","No library templates match this search. You can still create a scope from scratch.") ?? "No library templates match this search. You can still create a scope from scratch.")}</div>` : '')}</div>`;
        paneScopeTemplates.querySelector('[data-scope-add-back]')?.addEventListener('click', () => { if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['settingsView'], { settingsView:null, settingsEntity:null, scopeTemplateView:null }, { source:'project-scope-library-close' }); drawList(); });
        paneScopeTemplates.querySelector('[data-library-search]')?.addEventListener('input', (event) => { libraryQuery = event.currentTarget.value || ''; drawAddScope(); paneScopeTemplates.querySelector('[data-library-search]')?.focus(); });
        paneScopeTemplates.querySelector('[data-library-scratch]')?.addEventListener('click', () => beginScopeCreation('scratch'));
        paneScopeTemplates.querySelectorAll('[data-library-template]').forEach((button) => button.addEventListener('click', () => beginScopeCreation(button.dataset.libraryTemplate)));
      };
      const drawNewScope = (statusText = '') => {
        if (!newScopeDraft) return drawAddScope();
        const definition = newScopeDraft.definition;
        const stats = templateStats({ ...definition, definition });
        paneScopeTemplates.innerHTML = `<div class="scope-templates-page"><header class="scope-editor-head"><div class="scope-editor-title"><button class="scope-editor-back" type="button" data-scope-create-back aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_98b2080925f5ef","Back to scope library") ?? "Back to scope library")}"><i class="fas fa-arrow-left"></i></button><div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_ffbb027ad4e3cf","Customize New Project Scope") ?? "Customize New Project Scope")}</h3><p>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_d1ef0af1a457f3",`Starting from ${v0}. Your source template will not be changed.`,{v0}) ?? `Starting from ${v0}. Your source template will not be changed.`)(escapeHtml(newScopeDraft.library_name))}</p></div></div></header><div class="scope-create-review"><section class="scope-editor-card"><h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_ece2db8b31bae9","Scope details") ?? "Scope details")}</h4><p class="scope-editor-card-intro">${(globalThis.PlatformLanguage?.htmlText("settings","m_a13dfd4cec15cb","Give this version a distinct name and adjust its basic identity before creating it. Its board, automations, fields, resources, checklists, and commissions will carry over from the selected template.") ?? "Give this version a distinct name and adjust its basic identity before creating it. Its board, automations, fields, resources, checklists, and commissions will carry over from the selected template.")}</p><div class="scope-editor-grid"><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_8cf345002184e5","Name") ?? "Name")}<input data-new-scope-field="name" value="${String(escapeHtml(definition.name))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_bfbafdc3391e00","Alternate Roof Replacement") ?? "Alternate Roof Replacement")}"></label><label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_aa136ecb65672f","Description") ?? "Description")}<input data-new-scope-field="description" value="${String(escapeHtml(definition.description || ''))}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_f8b91fd2c37a55","What this project scope is used for") ?? "What this project scope is used for")}"></label><label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_515f3d2c295b19","Detailed instructions") ?? "Detailed instructions")}<textarea data-new-scope-field="details">${String(escapeHtml(definition.details || ''))}</textarea></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_db7002926d9977","Color") ?? "Color")}<span class="scope-color-field"><input type="color" data-new-scope-color-picker value="${String(escapeHtml(safeColor(definition.color)))}"><input data-new-scope-field="color" value="${String(escapeHtml(safeColor(definition.color)))}"></span></label><label>${(globalThis.PlatformLanguage?.htmlText("settings","m_3e4ee0ace818e7","Icon") ?? "Icon")}<input data-new-scope-field="icon" value="${String(escapeHtml(definition.icon || 'fa-diagram-project'))}"></label><label class="wide">Scope category<select data-new-scope-bucket>${String(routingConfig.buckets.map((bucket) => `<option value="${escapeHtml(bucket.id)}" ${bucket.id === newScopeDraft.bucket_id ? 'selected' : ''}>${escapeHtml(bucket.name)}</option>`).join(''))}</select></label><div class="wide scope-templates-actions" style="justify-content:flex-start"><button type="button" class="cs-btn primary" data-new-scope-submit><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9e9dc47bf0d9a6"," Create Project Scope") ?? " Create Project Scope")}</button><span class="cs-note" data-new-scope-status>${String(escapeHtml(statusText))}</span></div></div></section><aside class="scope-create-summary" style="--scope-color:${String(escapeHtml(safeColor(definition.color)))}"><span class="scope-create-summary-icon"><i class="fas ${String(escapeHtml(iconClass(definition.icon)))}"></i></span><h4>${String(escapeHtml(newScopeDraft.library_name))}</h4><p>${String(newScopeDraft.library_id === 'scratch' ? 'A clean scope with one starting stage.' : 'A reusable library template copied into a brand-new project scope.')}</p><ul><li>${((v15,v16) => globalThis.PlatformLanguage?.htmlText("settings","m_30c35c25a41278",`${v15} existing to-do${v16}`,{v15,v16}) ?? `${v15} existing to-do${v16}`)(stats.todos,stats.todos === 1 ? '' : 's')}</li><li>${((v17,v18) => globalThis.PlatformLanguage?.htmlText("settings","m_15bdc83d5cc466",`${v17} custom field${v18}`,{v17,v18}) ?? `${v17} custom field${v18}`)(stats.fields,stats.fields === 1 ? '' : 's')}</li><li>${((v19,v20) => globalThis.PlatformLanguage?.htmlText("settings","m_2ad0caa2cf428a",`${v19} resource list${v20}`,{v19,v20}) ?? `${v19} resource list${v20}`)(stats.resourceLists,stats.resourceLists === 1 ? '' : 's')}</li><li>${(globalThis.PlatformLanguage?.htmlText("settings","m_5450868afb6124","All template automations preserved") ?? "All template automations preserved")}</li></ul></aside></div></div>`;
        const status = () => paneScopeTemplates.querySelector('[data-new-scope-status]');
        paneScopeTemplates.querySelector('[data-scope-create-back]')?.addEventListener('click', () => { if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['settingsEntity'], { settingsView:'library', settingsEntity:null, scopeTemplateView:null }, { source:'project-scope-create-close' }); drawAddScope(); });
        paneScopeTemplates.querySelectorAll('[data-new-scope-field]').forEach((input) => input.addEventListener('input', () => { definition[input.dataset.newScopeField] = input.value; if (status()) status().textContent = ''; }));
        paneScopeTemplates.querySelector('[data-new-scope-color-picker]')?.addEventListener('input', (event) => { definition.color = event.currentTarget.value; const input = paneScopeTemplates.querySelector('[data-new-scope-field="color"]'); if (input) input.value = definition.color; });
        paneScopeTemplates.querySelector('[data-new-scope-bucket]')?.addEventListener('change', (event) => { newScopeDraft.bucket_id = event.currentTarget.value; });
        paneScopeTemplates.querySelector('[data-new-scope-submit]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget; const statusNode = status(); const name = String(definition.name || '').trim();
          if (!name) { if (statusNode) statusNode.textContent = (globalThis.PlatformLanguage?.text("settings","m_16790afa26845a","Name is required.") ?? "Name is required."); return; }
          const baseId = scopeIdFromName(name); let id = baseId; let suffix = 2; while (templates.some((template) => template.id === id)) id = `${baseId}_${suffix++}`;
          const sourceId = newScopeDraft.library_id === 'scratch' ? 'new_project_scope' : newScopeDraft.library_id;
          const remapBoardIds = (value) => { if (Array.isArray(value)) return value.map(remapBoardIds); if (!value || typeof value !== 'object') return value; return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, key === 'board_id' && child === sourceId ? id : remapBoardIds(child)])); };
          let next = remapBoardIds(JSON.parse(JSON.stringify(definition)));
          next = { ...next, id, name, status:'active', expected_version:undefined, metadata:{ ...(next.metadata || {}), preset:false, created_in:'project_scopes', ...(newScopeDraft.library_id !== 'scratch' ? { based_on_preset:newScopeDraft.library_id, library_template_id:newScopeDraft.library_id } : {}) }, work_plan:{ ...(next.work_plan || {}), title:name } };
          if (newScopeDraft.library_id === 'scratch') next.proposal = { ...(next.proposal || {}), piece_types:[id] };
          next.category_ids = newScopeDraft.bucket_id ? [newScopeDraft.bucket_id] : [];
          button.disabled = true; if (statusNode) statusNode.textContent = (globalThis.PlatformLanguage?.text("settings","m_ec44c29af2ad37","Creating project scope…") ?? "Creating project scope…");
          try {
            const result = await window.PlatformAPI.scopes.save(orgId, branchId, id, next); const created = result?.template || { ...next, enabled:true, version:1 }; templates = [...templates, created];
            window.dispatchEvent(new CustomEvent('fm:scope-templates:updated', { detail:{ template:created, created:true, based_on:newScopeDraft.library_id } }));
            draftDefinition = definitionFor(created); routeToScope(id, 'details', 'replace'); drawEditor('Project scope created from template.');
          } catch (error) { button.disabled = false; if (statusNode) statusNode.textContent = error?.message || 'Could not create this project scope.'; }
        });
      };
      const checklistAssignmentPreset = (checklist) => {
        if (!checklist?.assignment_policy || typeof checklist.assignment_policy !== 'object') {
          if (checklist?.audience === 'crew') return 'crew';
          if (checklist?.audience === 'supervisor') return 'supervisor';
        }
        const rules = Array.isArray(checklist?.assignment_policy?.rules) ? checklist.assignment_policy.rules : [];
        if (!rules.length) return 'everyone';
        const roleIds = [...new Set(rules.flatMap((rule) => Array.isArray(rule?.role_ids) ? rule.role_ids : []))].sort();
        const hasCrewGroup = rules.some((rule) => Array.isArray(rule?.subject_types) && rule.subject_types.includes('resource_group') && Array.isArray(rule?.group_kind_ids) && rule.group_kind_ids.includes('crew'));
        const onlyUsers = rules.every((rule) => Array.isArray(rule?.subject_types) && rule.subject_types.length === 1 && rule.subject_types[0] === 'organization_user');
        if (hasCrewGroup && roleIds.join(',') === ['crew_foreman', 'crew_member'].sort().join(',')) return 'crew';
        if (onlyUsers && roleIds.length === 1) return `role:${roleIds[0]}`;
        return 'custom';
      };
      const checklistAssignmentRules = (preset, existingRules = []) => {
        if (preset === 'custom') return existingRules;
        if (preset === 'crew') return [
          { id:'production_crews', subject_types:['resource_group'], group_kind_ids:['crew'] },
          { id:'field_people', subject_types:['organization_user'], role_ids:['crew_member', 'crew_foreman'] }
        ];
        if (preset.startsWith('role:')) {
          const roleId = preset.slice(5);
          return [{ id:`role_${roleId}`, subject_types:['organization_user'], role_ids:[roleId] }];
        }
        return [];
      };
      const checklistAssignmentsMarkup = (definition) => {
        const checklists = Array.isArray(definition?.checklists) ? definition.checklists : [];
        if (!checklists.length) return `<div class="scope-commission-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_313a8b1aef9e37","This template does not create any project checklists.") ?? "This template does not create any project checklists.")}</div>`;
        return `<div class="scope-checklist-assignments">${checklists.map((checklist, index) => {
          const preset = checklistAssignmentPreset(checklist);
          const policy = checklist?.assignment_policy && typeof checklist.assignment_policy === 'object' ? checklist.assignment_policy : {};
          const customer = checklist?.customer_access && typeof checklist.customer_access === 'object' ? checklist.customer_access : {};
          const roleOptions = workforceActiveAccessRoles().map((role) => {
            const roleId = workforceText(role.id, role.role_id);
            return `<option value="role:${escapeHtml(roleId)}" ${preset === `role:${roleId}` ? 'selected' : ''}>${escapeHtml(workforceText(role.name, role.label, roleId))}</option>`;
          }).join('');
          return `<div class="scope-checklist-assignment" data-scope-checklist-assignment="${String(index)}">
            <div class="scope-checklist-assignment-head"><i class="fas fa-clipboard-check"></i><span><strong>${String(escapeHtml(checklist?.title || checklist?.name || `Checklist ${index + 1}`))}</strong><span>${String(escapeHtml(checklist?.description || 'Assignment defaults for each project created from this scope.'))}</span></span></div>
            <div class="scope-editor-grid">
              <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_39b74b7fcdf59f","Eligible people or groups") ?? "Eligible people or groups")}<select data-checklist-assignment-preset>
                <option value="everyone" ${String(preset === 'everyone' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("settings","m_aed3c56cc9dd24","Everyone with checklist access") ?? "Everyone with checklist access")}</option>
                <option value="crew" ${String(preset === 'crew' ? 'selected' : '')}>${(globalThis.PlatformLanguage?.htmlText("settings","m_c8503649127552","Crew members and crews") ?? "Crew members and crews")}</option>
                ${String(roleOptions)}
                ${String(preset.startsWith('role:') && !roleOptions.includes(`value="${escapeHtml(preset)}"`) ? `<option value="${escapeHtml(preset)}" selected>${escapeHtml(preset.slice(5))}</option>` : '')}
                ${String(preset === 'custom' ? `<option value="custom" selected>${(globalThis.PlatformLanguage?.htmlText("settings","m_559432023f1af1","Custom policy (Advanced definition)") ?? "Custom policy (Advanced definition)")}</option>` : '')}
              </select></label>
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_e7439c3f872f97","Require a specific assignment") ?? "Require a specific assignment")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_06739365790af2","Off allows any eligible person or group to complete it.") ?? "Off allows any eligible person or group to complete it.")}</small></span><button type="button" class="scope-switch ${String(policy.allow_unassigned === false ? 'on' : '')}" data-checklist-assignment-required aria-pressed="${String(policy.allow_unassigned === false)}"></button></div>
            </div>
            <p class="scope-checklist-assignment-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_3f5a2417f3b063","The scope controls eligibility. The project checklist can then be assigned to a specific eligible person or crew.") ?? "The scope controls eligibility. The project checklist can then be assigned to a specific eligible person or crew.")}</p>
            <div class="scope-checklist-switches">
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_c9ea2900a89892","Show on customer portal") ?? "Show on customer portal")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_0715fd1bab5fcb","Off keeps the checklist completely private.") ?? "Off keeps the checklist completely private.")}</small></span><button type="button" class="scope-switch ${String(customer.visible === true ? 'on' : '')}" data-checklist-customer-visible></button></div>
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_9d23f07afae878","Customer can complete items") ?? "Customer can complete items")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_a33399f93ae5cf","Allows completion, notes, ratings, and evidence.") ?? "Allows completion, notes, ratings, and evidence.")}</small></span><button type="button" class="scope-switch ${String(customer.can_complete === true ? 'on' : '')}" data-checklist-customer-complete ${String(customer.visible === true ? '' : 'disabled')}></button></div>
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_2f266c7c0e1337","Customer can edit the list") ?? "Customer can edit the list")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_e1962faac1384a","Allows adding, renaming, and removing items.") ?? "Allows adding, renaming, and removing items.")}</small></span><button type="button" class="scope-switch ${String(customer.can_edit_items === true ? 'on' : '')}" data-checklist-customer-edit ${String(customer.visible === true ? '' : 'disabled')}></button></div>
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_4218736b5cd820","Customer voice access") ?? "Customer voice access")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_385d8a50c4a2b6","Requires customer completion access.") ?? "Requires customer completion access.")}</small></span><button type="button" class="scope-switch ${String(customer.voice_mode && customer.voice_mode !== 'off' ? 'on' : '')}" data-checklist-customer-voice ${String(customer.visible === true && customer.can_complete === true ? '' : 'disabled')}></button></div>
              ${String(customer.voice_mode && customer.voice_mode !== 'off' ? `<div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_b34bc38922c9c5","Voice behavior") ?? "Voice behavior")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_ae98c60b8482aa","Editing by voice also requires list editing.") ?? "Editing by voice also requires list editing.")}</small></span><div class="scope-voice-mode"><button type="button" class="${customer.voice_mode !== 'edit' ? 'on' : ''}" data-checklist-voice-mode="complete">${(globalThis.PlatformLanguage?.htmlText("settings","m_ae59d279066e5c","Complete only") ?? "Complete only")}</button><button type="button" class="${customer.voice_mode === 'edit' ? 'on' : ''}" data-checklist-voice-mode="edit" ${customer.can_edit_items === true ? '' : 'disabled'}>${(globalThis.PlatformLanguage?.htmlText("settings","m_9f2ea34fbdb3b1","Complete + edit") ?? "Complete + edit")}</button></div></div>` : '')}
            </div>
          </div>`;
        }).join('')}</div>`;
      };
      const scopeIconChoices = (current) => {
        const choices=[['fa-house-chimney','Home'],['fa-house','House'],['fa-helmet-safety','Construction'],['fa-hammer','Repairs'],['fa-screwdriver-wrench','Service'],['fa-utensils','Kitchen'],['fa-paint-roller','Painting'],['fa-faucet','Plumbing'],['fa-bolt','Electrical'],['fa-solar-panel','Solar'],['fa-door-open','Doors'],['fa-border-all','Windows'],['fa-building','Commercial'],['fa-tree','Landscaping'],['fa-truck','Delivery'],['fa-clipboard-check','Inspection'],['fa-ruler-combined','Measurements'],['fa-calendar-check','Appointment'],['fa-handshake','Sales'],['fa-file-signature','Contract'],['fa-layer-group','Scope'],['fa-diagram-project','Workflow'],['fa-toolbox','Maintenance'],['fa-shield-alt','Warranty']];
        const icon=iconClass(current);if(!choices.some(c=>c[0]===icon))choices.unshift([icon,'Current icon']);return choices;
      };
      const scopeWorkItems = (definition) => {
        const items=[];
        const visit=(nodes,path=[]) => (nodes || []).forEach((node,i)=>{const pointer=[...path,i];items.push({node,path:pointer});visit(node.children,[...pointer,'children']);});
        visit(definition?.work_plan?.root_nodes,['work_plan','root_nodes']);return items;
      };
      const workflowNodeOptions = (selected, empty='Whole scope') => {
        const items=scopeWorkItems(draftDefinition || {});
        return `<option value="">${escapeHtml(empty)}</option>${selected && !items.some(item=>item.node.id===selected) ? ("<option selected value=\"" + String(escapeHtml(selected)) + "\">" + ((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_5f36f44b828492",`Unavailable work item (${v1})`,{v1}) ?? `Unavailable work item (${v1})`)(escapeHtml(selected)) + "</option>") : ''}${items.map(({node})=>`<option value="${escapeHtml(node.id)}" ${node.id===selected?'selected':''}>${escapeHtml(node.title || node.id)}</option>`).join('')}`;
      };
      const boardStructureMarkup = (definition) => {
        const plan=definition.work_plan || {},root=plan.root_nodes?.[0] || {};
        const items=scopeWorkItems(definition), titles=new Map(items.map(({node})=>[node.id,node.title || node.id]));
        const columns=(root.children || []).filter(node=>String(node.terminology_key || '').endsWith('stage'));
        const canceled=plan.metadata?.canceled_column;
        const columnCount=columns.length + (canceled?.id && !columns.some(n=>n.id===canceled.id)?1:0);
        const color=safeColor(definition.color || plan.metadata?.board_color);
        // A sales board may show new leads (projects with no scope yet) as its first column.
        const salesBoard=Array.isArray(definition.category_ids) && definition.category_ids.includes('sales');
        const newLeadsColumn=salesBoard && !!plan.metadata?.new_leads_column;
        const newLeadsOption=salesBoard?`<label class="scope-board-option"><input type="checkbox" data-board-new-leads ${newLeadsColumn?'checked':''}> ${(globalThis.PlatformLanguage?.htmlText("settings","board_new_leads","Show new leads (no scope yet) as a first New lead column. Dropping one on a stage starts this scope.") ?? "Show new leads (no scope yet) as a first New lead column. Dropping one on a stage starts this scope.")}</label>`:'';
        const newLeadsPreview=newLeadsColumn?`<section class="scope-board-column" style="--column-color:#667085"><header><strong>${(globalThis.PlatformLanguage?.htmlText("settings","board_new_leads_title","New lead") ?? "New lead")}</strong></header><p>${(globalThis.PlatformLanguage?.htmlText("settings","board_new_leads_sub","Leads without a scope yet, from every board that shows them.") ?? "Leads without a scope yet, from every board that shows them.")}</p></section>`:'';
        const card=({node,path})=>{
          const isTodo=node.actionable===true || node.show_in_todo_list===true;
          const event=node.external_triggers?.find(trigger=>trigger.event)?.event;
          const target=isTodo?`data-board-artifact="todos:${escapeHtml(path.join('/'))}"`:event?`data-board-event="${escapeHtml(event)}"`:'data-scope-section-link="developer"';
          return `<button type="button" class="scope-board-task" ${target}><i class="fas ${isTodo?'fa-list-check':'fa-circle-check'}" aria-hidden="true"></i><span>${escapeHtml(node.title || node.id)}${isTodo?'':`<small>${(globalThis.PlatformLanguage?.htmlText("settings","m_2a3b74748b9335","Workflow milestone") ?? "Workflow milestone")}</small>`}</span><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></button>`;
        };
        const column=node=>{
          const entry=items.find(item=>item.node===node);
          const work=items.filter(item=>entry && item.path.length>=entry.path.length && entry.path.every((part,i)=>item.path[i]===part) && (item.node.actionable===true || item.node.show_in_todo_list===true || (item.path.length>entry.path.length && !item.node.children?.length)));
          return `<section class="scope-board-column" style="--column-color:${escapeHtml(safeColor(node.color || node.metadata?.color || color))}"><header><strong>${escapeHtml(node.title || node.id)}</strong><span>${work.length}</span></header>${node.description?`<p>${escapeHtml(node.description)}</p>`:''}${node.depends_on?.length?`<div class="scope-board-after">After ${node.depends_on.map(id=>escapeHtml(titles.get(id)||id)).join(', ')}</div>`:''}<div class="scope-board-work">${work.map(card).join('') || `<span class="scope-board-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_24d48cd76307bc","No preset work or milestones") ?? "No preset work or milestones")}</span>`}</div></section>`;
        };
        return `<div class="scope-data-bar"><strong>${String(escapeHtml(definition.name))}</strong><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_2fd6a81ab9cbd7","1 board") ?? "1 board")}</span><span>${String(columnCount)} ${String(columnCount===1?'column':'columns')}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_8b9dca4e5a1a18","Configuration preview") ?? "Configuration preview")}</span></div><p class="scope-editor-card-intro">${(globalThis.PlatformLanguage?.htmlText("settings","m_48b0d3789ce295","Projects appear as cards in these stage columns. Each column shows its preset work and workflow milestones.") ?? "Projects appear as cards in these stage columns. Each column shows its preset work and workflow milestones.")}</p>${newLeadsOption}<div class="scope-board-preview">${newLeadsPreview}${String(columns.map(column).join(''))}${String(canceled?.id && !columns.some(n=>n.id===canceled.id)?`<section class="scope-board-column" style="--column-color:${escapeHtml(safeColor(canceled.color))}"><header><strong>${escapeHtml(canceled.title || (globalThis.PlatformLanguage?.text("settings","m_9863f11d60b2fa","Cancelled") ?? "Cancelled"))}</strong></header><p>${escapeHtml(canceled.description || 'Cancelled projects appear here.')}</p></section>`:'')}${String(!columns.length?`<div class="scope-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_b0f8e6e3f8102d","No board columns are configured. Stage nodes under the first work-plan root define the columns.") ?? "No board columns are configured. Stage nodes under the first work-plan root define the columns.")}</div>`:'')}</div><div class="scope-board-links"><button class="cs-btn ghost" type="button" data-scope-section-link="todos">${(globalThis.PlatformLanguage?.htmlText("settings","m_b21c9d45067b73","All work items") ?? "All work items")}</button><button class="cs-btn ghost" type="button" data-scope-section-link="automations">${(globalThis.PlatformLanguage?.htmlText("settings","m_e3f53b6cfc3225","Stage transition rules") ?? "Stage transition rules")}</button><button class="cs-btn ghost" type="button" data-scope-section-link="developer">${(globalThis.PlatformLanguage?.htmlText("settings","m_05e0c5c240e16f","Board configuration") ?? "Board configuration")}</button></div>`;
      };
      const setScopeSaveStatus = (message) => {
        scopeSaveStatus = message;
        const status = paneScopeTemplates.querySelector('[data-scope-status]');
        if (status) status.textContent = message;
      };
      const saveScopeDraft = async () => {
        clearTimeout(scopeSaveTimer);
        if (scopeSavePromise) { if (!await scopeSavePromise) return false; return !dirty || saveScopeDraft(); }
        if (!dirty) return true;
        const template = templates.find(item => item.id === selectedId);
        if (!template) return false;
        let nextDefinition;
        try {
          nextDefinition = structuredClone(draftDefinition || definitionFor(template));
          const jsonInput = paneScopeTemplates.querySelector('[data-scope-json]');
          if (jsonInput) nextDefinition = JSON.parse(jsonInput.value);
          nextDefinition.id = template.id;
          if (!String(nextDefinition.name || '').trim()) throw new Error('Name is required.');
        } catch (error) { setScopeSaveStatus(`Not saved: ${error.message || 'Check your changes.'}`); return false; }
        const draftSnapshot = scopeEditRevision;
        const savingId = template.id;
        setScopeSaveStatus('Saving…');
        scopeSavePromise = (async () => {
          try {
            const result = await window.PlatformAPI.scopes.save(orgId, branchId, savingId, { ...nextDefinition, expected_version:Number(template.version || template.current_version || 1) });
            const saved = result?.template;
            if (!saved) throw new Error('The server did not confirm the save.');
            templates = templates.map(item => item.id === saved.id ? saved : item);
            if (selectedId === savingId) {
              if (scopeEditRevision === draftSnapshot) { draftDefinition = definitionFor(saved); dirty = false; }
              const subtitle = paneScopeTemplates.querySelector('.scope-editor-title p');
              if (subtitle) subtitle.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_175cd749906902",`${v0} · Version ${v1}`,{v0,v1}) ?? `${v0} · Version ${v1}`)(saved.id,saved.version);
              const title = paneScopeTemplates.querySelector('.scope-editor-title h3');
              if (title) title.textContent = draftDefinition?.name || saved.name;
              setScopeSaveStatus(dirty ? 'Saving changes…' : 'All changes saved');
            }
            window.dispatchEvent(new CustomEvent('fm:scope-templates:updated', { detail:{ template:saved } }));
            return true;
          } catch (error) { setScopeSaveStatus(`Not saved: ${error?.message || 'Could not save. Edit again to retry.'}`); return false; }
          finally { scopeSavePromise = null; }
        })();
        const saved = await scopeSavePromise;
        if (saved && dirty && selectedId === savingId) return saveScopeDraft();
        return saved;
      };
      const drawEditor = (statusText = '') => {
        const template = templates.find((item) => item.id === selectedId);
        if (!template) { drawList(); return; }
        const definition = draftDefinition || definitionFor(template);
        const stats = templateStats(template);
        const version = Number(template.version || template.current_version || 1);
        const scopeScheduling = definition.customer_scheduling && typeof definition.customer_scheduling === 'object' ? definition.customer_scheduling : {};
        const scopeSchedulingFeature = window.Portal?.can?.('scheduling.customer_rescheduling') === true;
        paneScopeTemplates.innerHTML = `<div class="scope-templates-page scope-template-editor">
          <header class="scope-editor-head"><div class="scope-editor-title"><button class="scope-editor-back" type="button" data-scope-back aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_659a1740710975","Back to project scopes") ?? "Back to project scopes")}"><i class="fas fa-arrow-left"></i></button><div><h3>${String(escapeHtml(template.name || template.id))}</h3><p>${((v1,v2) => globalThis.PlatformLanguage?.htmlText("settings","m_1660f1905eb85b",`${v1} &middot; Version ${v2}`,{v1,v2}) ?? `${v1} &middot; Version ${v2}`)(escapeHtml(template.id),version)}</p></div></div><div class="scope-editor-controls"><span class="scope-editor-status" data-scope-status role="status" aria-live="polite">${String(escapeHtml(scopeSaveStatus))}</span><button class="cs-btn ghost" type="button" data-scope-disable><i class="fas fa-toggle-off"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_a0dc1e7b9e6e25"," Disable scope") ?? " Disable scope")}</button></div></header>
          <nav class="scope-editor-nav" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_71efbd50182ef7","Project scope settings") ?? "Project scope settings")}">${String([
            ['details','Details','fa-sliders'],['boards','Boards','fa-table-columns'],['scheduling','Customer Scheduling','fa-calendar-check'],['automations','Automations','fa-bolt'],
            ...Object.entries(window.FirstMateScopeArtifacts?.TYPES || {}).map(([id, info]) => [id, info[0], info[1]]),
            ['developer','Developer','fa-code'],...(canAutomations ? [['assistant','Assistant','fa-wand-magic-sparkles']] : [])
          ].map(([id,label,icon]) => `<button type="button" id="scope-editor-tab-${id}" role="tab" aria-controls="scope-editor-panel-${id}" aria-selected="${editorSection === id}" data-scope-editor-section="${id}" class="${editorSection === id ? 'active' : ''}"><i class="fas ${icon}"></i> ${escapeHtml(label)}<span data-scope-artifact-count="${id}"></span></button>`).join(''))}</nav>
          <div class="scope-editor-layout automation"><main class="scope-editor-main">${String(editorSection === 'details' ? `<div id="scope-editor-panel-details" role="tabpanel" aria-labelledby="scope-editor-tab-details" data-scope-details class="scope-basics">
            <div class="scope-editor-grid">
              <label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_92e98ae6a8fe9b","Scope name") ?? "Scope name")}<input data-scope-field="name" value="${escapeHtml(definition.name || '')}"></label>
              ${scopeDepartments.length > 1 ? `<fieldset class="wide scope-icon-field"><legend>${escapeHtml(scopeDepartmentLabel)}</legend><p class="scope-editor-card-intro">Responsible ${escapeHtml(scopeDepartmentLabel.toLowerCase())} for this workflow. Leave unselected for shared work. Stage choices can override this default.</p>${departmentChecks(definition.work_plan?.department_ids ?? definition.department_ids, 'data-scope-department')}</fieldset><fieldset class="wide scope-icon-field"><legend>Stage ${escapeHtml(scopeDepartmentLabel.toLowerCase())}</legend>${(definition.work_plan?.root_nodes || []).flatMap(root => root.children || []).filter(node => String(node.terminology_key || '').endsWith('stage')).map(node => `<details><summary>${escapeHtml(node.title)}</summary><label style="display:flex;gap:8px"><input type="checkbox" data-stage-department-inherit="${escapeHtml(node.id)}" ${node.department_ids === undefined ? 'checked' : ''}>Use workflow ${escapeHtml(scopeDepartmentLabel.toLowerCase())}</label>${departmentChecks(node.department_ids ?? definition.work_plan?.department_ids ?? definition.department_ids, `data-stage-department="${escapeHtml(node.id)}"`)}</details>`).join('')}</fieldset>` : ''}
              <label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_931f0950e047a8","Short description") ?? "Short description")}<input data-scope-field="description" value="${escapeHtml(definition.description || '')}"></label>
              <label class="wide">${(globalThis.PlatformLanguage?.htmlText("settings","m_d85a941de2dd2c","Instructions & notes") ?? "Instructions & notes")}<textarea data-scope-field="details" rows="4">${escapeHtml(definition.details || '')}</textarea></label>
              <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_db7002926d9977","Color") ?? "Color")}<span class="scope-color-field"><input type="color" value="${escapeHtml(safeColor(definition.color))}" data-scope-color><input data-scope-field="color" value="${escapeHtml(definition.color || '')}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_2d60b0c7f80b48","Scope color") ?? "Scope color")}"></span></label>
            </div>
            <fieldset class="scope-icon-field"><legend>${(globalThis.PlatformLanguage?.htmlText("settings","m_3e4ee0ace818e7","Icon") ?? "Icon")}</legend><div class="scope-icon-grid" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_c495752f4558ae","Scope icon") ?? "Scope icon")}">${scopeIconChoices(definition.icon).map(([icon,label])=>`<button type="button" data-scope-icon="${escapeHtml(icon)}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}" aria-pressed="${iconClass(definition.icon)===icon}"><i class="fas ${escapeHtml(icon)}" aria-hidden="true"></i><span>${escapeHtml(label)}</span></button>`).join('')}</div></fieldset>
          </div>` : editorSection === 'scheduling' ? `<div id="scope-editor-panel-scheduling" role="tabpanel" aria-labelledby="scope-editor-tab-scheduling" class="scope-scheduling-settings"><section class="scope-editor-card ${scopeSchedulingFeature ? '' : 'ss-disabled'}"><p class="scope-editor-card-intro">${(globalThis.PlatformLanguage?.htmlText("settings","m_1e5a266eb26011","Let customers reschedule their appointments. Individual appointments can override these defaults.") ?? "Let customers reschedule their appointments. Individual appointments can override these defaults.")}</p>
              ${scopeSchedulingFeature ? '' : `<div class="scope-editor-note" style="margin-bottom:12px"><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_0380f01d8a8266","Feature disabled") ?? "Feature disabled")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_73b0c8c3bf826d","Enable Customer Self-Scheduling in Features before this scope default takes effect.") ?? "Enable Customer Self-Scheduling in Features before this scope default takes effect.")}</div>`}
              <div class="scope-toggle-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_47efc69cb47f31","Customer can reschedule by default") ?? "Customer can reschedule by default")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_50b01da4e1a5de","Applies live availability, assignment, capacity, buffer, and travel rules.") ?? "Applies live availability, assignment, capacity, buffer, and travel rules.")}</small></span><button type="button" class="scope-switch ${scopeScheduling.enabled === true ? 'on' : ''}" data-scope-scheduling-enabled aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_47efc69cb47f31","Customer can reschedule by default") ?? "Customer can reschedule by default")}" aria-pressed="${scopeScheduling.enabled === true}"></button></div>
              <div class="scope-editor-grid" style="margin-top:12px">
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_21532e44a7c420","Minimum notice (minutes)") ?? "Minimum notice (minutes)")}<input type="number" min="0" step="15" data-scope-scheduling-field="min_notice_minutes" value="${escapeHtml(String(scopeScheduling.min_notice_minutes ?? 120))}"></label>
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_14300528593037","Booking horizon (days)") ?? "Booking horizon (days)")}<input type="number" min="1" max="365" data-scope-scheduling-field="booking_horizon_days" value="${escapeHtml(String(scopeScheduling.booking_horizon_days ?? 45))}"></label>
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_0c5d84545b19af","Maximum customer changes") ?? "Maximum customer changes")}<input type="number" min="0" max="20" data-scope-scheduling-field="max_reschedules" value="${escapeHtml(String(scopeScheduling.max_reschedules ?? 3))}"></label>
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_8619503856a0ce","Assignment behavior") ?? "Assignment behavior")}<select data-scope-scheduling-field="assignment_mode"><option value="best_available" ${scopeScheduling.assignment_mode !== 'preserve' && scopeScheduling.assignment_mode !== 'customer_choice' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_daeed1c0def75c","Best available") ?? "Best available")}</option><option value="preserve" ${scopeScheduling.assignment_mode === 'preserve' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_92c96961d02fca","Keep current assignment") ?? "Keep current assignment")}</option><option value="customer_choice" ${scopeScheduling.assignment_mode === 'customer_choice' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_7b14070e3b44d2","Customer chooses resource") ?? "Customer chooses resource")}</option></select></label>
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_d404ebcd52b855","Change review") ?? "Change review")}<select data-scope-scheduling-field="reschedule_approval"><option value="automatic" ${scopeScheduling.reschedule_approval !== 'required' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_18cf443d1817db","Apply immediately") ?? "Apply immediately")}</option><option value="required" ${scopeScheduling.reschedule_approval === 'required' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_d7948ea88e21e1","Require staff approval") ?? "Require staff approval")}</option></select></label>
                <label>${(globalThis.PlatformLanguage?.htmlText("settings","m_c81e87da4442c7","Customer decision update") ?? "Customer decision update")}<select data-scope-scheduling-field="reschedule_customer_notification"><option value="none" ${!scopeScheduling.reschedule_customer_notification || scopeScheduling.reschedule_customer_notification === 'none' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_c397a240c1f8c1","Portal only") ?? "Portal only")}</option><option value="sms" ${scopeScheduling.reschedule_customer_notification === 'sms' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_def279b4381c15","Text message") ?? "Text message")}</option><option value="email" ${scopeScheduling.reschedule_customer_notification === 'email' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_5d2b9327181e33","Email") ?? "Email")}</option><option value="both" ${scopeScheduling.reschedule_customer_notification === 'both' ? 'selected' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_9543ea7e37ff8d","Text and email") ?? "Text and email")}</option></select></label>
                <div class="wide scope-editor-card-intro">${scopeScheduling.reschedule_review_role_ids?.length ? `${scopeScheduling.reschedule_review_role_ids.length} configured staff roles can review requests.` : 'All eligible staff can review requests.'} <button type="button" class="cs-btn ghost" data-scope-section-link="developer">${(globalThis.PlatformLanguage?.htmlText("settings","m_b3c55cbce7a7de","Review configuration") ?? "Review configuration")}</button></div>
                <label class="wide"><span class="wf-check"><input type="checkbox" data-scope-scheduling-field="reschedule_staff_notification" ${scopeScheduling.reschedule_staff_notification === true ? 'checked' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_b83ec893c3ca17"," Notify staff whenever a customer reschedules") ?? " Notify staff whenever a customer reschedules")}</span></label>
                <label class="wide"><span class="wf-check"><input type="checkbox" data-scope-scheduling-field="reschedule_review_todo" ${scopeScheduling.reschedule_review_todo !== false ? 'checked' : ''}>${(globalThis.PlatformLanguage?.htmlText("settings","m_0c00990fe70135"," Add a project to-do when approval is required") ?? " Add a project to-do when approval is required")}</span></label>
              </div>
            </section></div>` : editorSection === 'developer' ? `<div id="scope-editor-panel-developer" role="tabpanel" aria-labelledby="scope-editor-tab-developer">
            <div class="scope-data-bar"><span>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_93359c06cccfee",`${v0} work nodes`,{v0}) ?? `${v0} work nodes`)(stats.nodes)}</span><span>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_f361e1c250ff11",`${v1} proposal inputs`,{v1}) ?? `${v1} proposal inputs`)(stats.fields)}</span><span>${((v2) => globalThis.PlatformLanguage?.htmlText("settings","m_023342e9dffd00",`${v2} resource lists`,{v2}) ?? `${v2} resource lists`)(stats.resourceLists)}</span><span>${((v3) => globalThis.PlatformLanguage?.htmlText("settings","m_29c733afb70414",`Version ${v3}`,{v3}) ?? `Version ${v3}`)(version)}</span></div>
            <div class="scope-json-wrap"><label for="scope-definition-json">${(globalThis.PlatformLanguage?.htmlText("settings","m_4fe20dd434f3aa","Scope definition") ?? "Scope definition")}</label><p class="scope-editor-card-intro">${(globalThis.PlatformLanguage?.htmlText("settings","m_2847bce37ce3cc","Stable IDs, custom functions, metadata, and configuration. Valid changes auto-save.") ?? "Stable IDs, custom functions, metadata, and configuration. Valid changes auto-save.")}</p><textarea id="scope-definition-json" spellcheck="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_e28c52ce582afc","Scope definition JSON") ?? "Scope definition JSON")}" data-scope-json>${escapeHtml(JSON.stringify(definition, null, 2))}</textarea><div class="scope-json-state" data-scope-json-state role="status">${(globalThis.PlatformLanguage?.htmlText("settings","m_b56f31932be2d3","Valid JSON") ?? "Valid JSON")}</div></div>
          </div>` : editorSection === 'boards' ? `<div id="scope-editor-panel-boards" role="tabpanel" aria-labelledby="scope-editor-tab-boards">${boardStructureMarkup(definition)}</div>` : editorSection === 'automations' ? `<div id="scope-editor-panel-automations" role="tabpanel" aria-labelledby="scope-editor-tab-automations" data-scope-events-host></div>` : editorSection === 'assistant' ? `<div id="scope-editor-panel-assistant" role="tabpanel" aria-labelledby="scope-editor-tab-assistant" class="scope-automation-host" data-scope-automation-host></div>` : window.FirstMateScopeArtifacts?.TYPES?.[editorSection] ? `<div id="scope-editor-panel-${editorSection}" role="tabpanel" aria-labelledby="scope-editor-tab-${editorSection}" data-scope-artifacts-host></div>` : '')}</main></div>
        </div>`;
        const scopeNav = paneScopeTemplates.querySelector('.scope-editor-nav');
        const activeScopeTab = scopeNav?.querySelector('[aria-selected="true"]');
        if (scopeNav && activeScopeTab && scopeNav.scrollWidth > scopeNav.clientWidth) scopeNav.scrollLeft=Math.max(0,activeScopeTab.offsetLeft-scopeNav.offsetLeft-12);
        const navigateArtifact = async (section, focus = {}) => {
          if (!await saveScopeDraft()) return;
          if (artifactHandle && !await artifactHandle.canLeave()) return;
          editorSection = section;
          if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'editor', settingsEntity:`scope:${selectedId}`, scopeTemplateView:section, scopeArtifact:focus.artifact || null, scopeArtifactFilter:'all', scopeEventFilter:'all', scopeAutomation:focus.rule || null, scopeEventFocus:focus.event || null }, { history:'push', source:'scope-artifact-link', ownedKeys:['scopeTemplateView','scopeArtifact','scopeAutomation','scopeEventFocus'] });
          drawEditor();
        };
        artifactHandle = null;
        const artifactHost = paneScopeTemplates.querySelector('[data-scope-artifacts-host]');
        if (artifactHost && window.FirstMateScopeArtifacts?.mount) artifactHandle = window.FirstMateScopeArtifacts.mount(artifactHost, {
          orgId, branchId, departments:scopeDepartments, departmentsLabel:scopeDepartmentLabel, templateId:template.id, type:editorSection, dirty,
          selected:window.Portal?.navigation?.read?.().scopeArtifact || '',
          filter:window.Portal?.navigation?.read?.().scopeArtifactFilter || 'all',
          onNavigate:navigateArtifact,
          onSaving:()=>setScopeSaveStatus('Saving…'),
          onSaveError:(error)=>setScopeSaveStatus(`Not saved: ${error?.message || 'Check the artifact.'}`),
          onSelect:(id) => { if (!window.Portal?.navigation?.applying) writeSettingsRoute({ scopeArtifact:id }, { history:'replace', source:'scope-artifact-selection', ownedKeys:['scopeArtifact'] }); },
          onFilter:(filter) => { if (!window.Portal?.navigation?.applying) writeSettingsRoute({ scopeArtifactFilter:filter }, { history:'replace', source:'scope-artifact-filter', ownedKeys:['scopeArtifactFilter'] }); },
          onCounts:(counts) => paneScopeTemplates.querySelectorAll('[data-scope-artifact-count]').forEach(el => { if (counts[el.dataset.scopeArtifactCount] != null) el.textContent = ` ${counts[el.dataset.scopeArtifactCount]}`; }),
          onSaved:(saved) => { if (!saved) return; templates = templates.map(item => item.id === saved.id ? saved : item); draftDefinition = definitionFor(saved); dirty = false; const subtitle = paneScopeTemplates.querySelector('.scope-editor-title p'); if (subtitle) subtitle.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_175cd749906902",`${v0} · Version ${v1}`,{v0,v1}) ?? `${v0} · Version ${v1}`)(saved.id,saved.version); window.dispatchEvent(new CustomEvent('fm:scope-templates:updated', { detail:{ template:saved } })); setScopeSaveStatus('All changes saved'); }
        });
        const eventsHost = paneScopeTemplates.querySelector('[data-scope-events-host]');
        if (eventsHost) {
          if (window.FirstMateScopeEvents?.mount) window.FirstMateScopeEvents.mount(eventsHost, {
            orgId, branchId, templateId:template.id, dirty,
            selected:window.Portal?.navigation?.read?.().scopeEventFocus || '',
            rule:window.Portal?.navigation?.read?.().scopeAutomation || '',
            onArtifact:(artifact) => navigateArtifact(artifact.type, { artifact:artifact.id }),
            filter:window.Portal?.navigation?.read?.().scopeEventFilter || 'all',
            onFilter:({ filter }) => { if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'editor', settingsEntity:`scope:${selectedId}`, scopeTemplateView:'automations', scopeEventFilter:filter }, { history:'replace', source:'scope-events-filter', ownedKeys:['scopeEventFilter'] }); }
          });
          else eventsHost.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_e89034651fe2ee","Scope events failed to load. Refresh to try again.") ?? "Scope events failed to load. Refresh to try again.")}</div>`;
        }
        const automationHost = paneScopeTemplates.querySelector('[data-scope-automation-host]');
        if (automationHost) {
          if (window.FirstMateAutomationsSettings?.mount) window.FirstMateAutomationsSettings.mount(automationHost, { orgId, branchId, templateId:template.id, routeSub:'project_scopes', showToast });
          else automationHost.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_27b2d1395677a6","Automation settings failed to load.") ?? "Automation settings failed to load.")}</div>`;
        }
        const markDirty = () => { dirty = true; scopeEditRevision++; setScopeSaveStatus('Saving changes…'); clearTimeout(scopeSaveTimer); scopeSaveTimer = setTimeout(() => void saveScopeDraft(), 700); };
        paneScopeTemplates.querySelectorAll('[data-scope-editor-section]').forEach((button) => button.addEventListener('click', async () => {
          if (!await saveScopeDraft()) return;
          if (artifactHandle && !await artifactHandle.canLeave()) return;
          editorSection = ['boards', 'scheduling', 'developer', 'automations', 'todos', 'checklists', 'documents', 'materials', 'events', 'notifications', 'communications', 'resources', 'fields', 'calls', 'transitions', 'workflows', 'portal', 'payments', 'other', 'assistant'].includes(button.dataset.scopeEditorSection) ? button.dataset.scopeEditorSection : 'details';
          if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'project_scopes', settingsView:'editor', settingsEntity:`scope:${selectedId}`, scopeTemplateView:editorSection, scopeArtifact:null, scopeAutomation:null, scopeEventFocus:null }, { history:'push', source:'project-scope-section', ownedKeys:['scopeTemplateView','scopeArtifact','scopeAutomation','scopeEventFocus'] });
          drawEditor(statusText);
        }));
        paneScopeTemplates.querySelector('[data-board-new-leads]')?.addEventListener('change', (event) => {
          draftDefinition ||= structuredClone(definition);
          const plan = draftDefinition.work_plan = { ...(draftDefinition.work_plan || {}) };
          const metadata = plan.metadata = { ...(plan.metadata || {}) };
          if (event.currentTarget.checked) metadata.new_leads_column = true; else delete metadata.new_leads_column;
          markDirty();
          drawEditor('Saving changes…');
        });
        paneScopeTemplates.querySelectorAll('[data-scope-department]').forEach(input => input.addEventListener('change', () => {
          const ids = [...paneScopeTemplates.querySelectorAll('[data-scope-department]:checked')].map(el => el.value);
          draftDefinition = { ...(draftDefinition || definition), department_ids:ids, work_plan:{ ...(draftDefinition || definition).work_plan, department_ids:ids } }; markDirty();
        }));
        paneScopeTemplates.querySelectorAll('[data-stage-department], [data-stage-department-inherit]').forEach(input => input.addEventListener('change', () => {
          draftDefinition ||= structuredClone(definition);
          const id = input.dataset.stageDepartment || input.dataset.stageDepartmentInherit;
          const node = (draftDefinition.work_plan?.root_nodes || []).flatMap(root => root.children || []).find(node => node.id === id);
          if (!node) return;
          const inherit = [...paneScopeTemplates.querySelectorAll('[data-stage-department-inherit]')].find(el => el.dataset.stageDepartmentInherit === id);
          if (input.dataset.stageDepartment) inherit.checked = false;
          if (inherit.checked) delete node.department_ids;
          else node.department_ids = [...paneScopeTemplates.querySelectorAll('[data-stage-department]:checked')].filter(el => el.dataset.stageDepartment === id).map(el => el.value);
          markDirty();
        }));
        paneScopeTemplates.querySelectorAll('[data-scope-field]').forEach((input) => {
          const updateDraft = () => { draftDefinition = { ...(draftDefinition || definition), [input.dataset.scopeField]:input.value }; markDirty(); };
          input.addEventListener('input', updateDraft); input.addEventListener('change', updateDraft);
        });
        paneScopeTemplates.querySelectorAll('[data-scope-icon]').forEach(button=>button.addEventListener('click',()=>{
          draftDefinition={...(draftDefinition || definition),icon:button.dataset.scopeIcon};
          paneScopeTemplates.querySelectorAll('[data-scope-icon]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
          markDirty();
        }));
        paneScopeTemplates.querySelectorAll('[data-board-event]').forEach(button=>button.addEventListener('click',()=>navigateArtifact('automations',{event:button.dataset.boardEvent})));
        paneScopeTemplates.querySelectorAll('[data-board-artifact]').forEach(button=>button.addEventListener('click',()=>navigateArtifact('todos',{artifact:button.dataset.boardArtifact})));
        paneScopeTemplates.querySelectorAll('[data-scope-section-link]').forEach(button=>button.addEventListener('click',()=>navigateArtifact(button.dataset.scopeSectionLink)));
        const colorPicker = paneScopeTemplates.querySelector('[data-scope-color]');
        colorPicker?.addEventListener('input', () => { const colorText = paneScopeTemplates.querySelector('[data-scope-field="color"]'); if (colorText) colorText.value = colorPicker.value; draftDefinition = { ...(draftDefinition || definition), color:colorPicker.value }; markDirty(); });
        paneScopeTemplates.querySelector('[data-scope-field="color"]')?.addEventListener('input', (event) => { if (/^#[0-9a-f]{6}$/i.test(event.currentTarget.value.trim()) && colorPicker) colorPicker.value = event.currentTarget.value.trim(); });
        const updateScopeScheduling = (patch, redraw = false) => {
          const currentDefinition = draftDefinition || definition;
          draftDefinition = { ...currentDefinition, customer_scheduling:{ ...(currentDefinition.customer_scheduling || {}), actions:['reschedule'], ...patch } };
          markDirty();
          if (redraw) drawEditor(statusText);
        };
        paneScopeTemplates.querySelector('[data-scope-scheduling-enabled]')?.addEventListener('click', () => updateScopeScheduling({ enabled:scopeScheduling.enabled !== true }, true));
        paneScopeTemplates.querySelectorAll('[data-scope-scheduling-field]').forEach((input) => input.addEventListener('change', () => {
          const key = input.dataset.scopeSchedulingField;
          const numeric = ['min_notice_minutes','booking_horizon_days','max_reschedules'].includes(key);
          const value = input.type === 'checkbox'
            ? input.checked === true
            : key === 'reschedule_review_role_ids'
              ? input.value.split(',').map((entry) => entry.trim()).filter(Boolean)
              : numeric ? Math.max(0, Number(input.value) || 0) : input.value;
          updateScopeScheduling({ [key]:value });
        }));
        paneScopeTemplates.querySelectorAll('[data-scope-checklist-assignment]').forEach((card) => {
          const updateAssignment = () => {
            const index = Number(card.dataset.scopeChecklistAssignment);
            const currentDefinition = draftDefinition || definition;
            const checklists = [...(Array.isArray(currentDefinition.checklists) ? currentDefinition.checklists : [])];
            const checklist = { ...(checklists[index] || {}) };
            const existingPolicy = checklist.assignment_policy && typeof checklist.assignment_policy === 'object' ? checklist.assignment_policy : {};
            const preset = card.querySelector('[data-checklist-assignment-preset]')?.value || 'everyone';
            const required = card.querySelector('[data-checklist-assignment-required]')?.classList.contains('on') === true;
            checklist.assignment_policy = {
              ...existingPolicy,
              schema_version:1,
              mode:'any',
              allow_unassigned:!required,
              rules:checklistAssignmentRules(preset, Array.isArray(existingPolicy.rules) ? existingPolicy.rules : [])
            };
            checklists[index] = checklist;
            draftDefinition = { ...currentDefinition, checklists };
            markDirty();
          };
          card.querySelector('[data-checklist-assignment-preset]')?.addEventListener('change', updateAssignment);
          card.querySelector('[data-checklist-assignment-required]')?.addEventListener('click', (event) => {
            event.currentTarget.classList.toggle('on');
            updateAssignment();
          });
          const updateCustomer = (patch) => {
            const index = Number(card.dataset.scopeChecklistAssignment);
            const currentDefinition = draftDefinition || definition;
            const checklists = [...(Array.isArray(currentDefinition.checklists) ? currentDefinition.checklists : [])];
            const checklist = { ...(checklists[index] || {}) };
            let access = { schema_version:1, visible:false, can_complete:false, can_edit_items:false, voice_mode:'off', ...(checklist.customer_access || {}), ...patch };
            if (!access.visible) access = { schema_version:1, visible:false, can_complete:false, can_edit_items:false, voice_mode:'off' };
            if (!access.can_complete) access.voice_mode = 'off';
            if (!access.can_edit_items && access.voice_mode === 'edit') access.voice_mode = 'complete';
            checklist.customer_access = access;
            checklists[index] = checklist;
            draftDefinition = { ...currentDefinition, checklists };
            markDirty();
            drawEditor(statusText);
          };
          const renderedChecklist = (Array.isArray((draftDefinition || definition).checklists) ? (draftDefinition || definition).checklists : [])[Number(card.dataset.scopeChecklistAssignment)] || {};
          const customer = renderedChecklist.customer_access && typeof renderedChecklist.customer_access === 'object' ? renderedChecklist.customer_access : {};
          card.querySelector('[data-checklist-customer-visible]')?.addEventListener('click', () => updateCustomer({ visible:customer.visible !== true }));
          card.querySelector('[data-checklist-customer-complete]')?.addEventListener('click', () => updateCustomer({ can_complete:customer.can_complete !== true }));
          card.querySelector('[data-checklist-customer-edit]')?.addEventListener('click', () => updateCustomer({ can_edit_items:customer.can_edit_items !== true }));
          card.querySelector('[data-checklist-customer-voice]')?.addEventListener('click', () => updateCustomer({ voice_mode:customer.voice_mode && customer.voice_mode !== 'off' ? 'off' : 'complete' }));
          card.querySelectorAll('[data-checklist-voice-mode]').forEach((button) => button.addEventListener('click', () => {
            if (!button.disabled) updateCustomer({ voice_mode:button.dataset.checklistVoiceMode });
          }));
        });
        const goBack = async () => {
          if (!await saveScopeDraft()) return;
          if (artifactHandle && !await artifactHandle.canLeave()) return;
          if (!window.Portal?.navigation?.applying) window.Portal?.navigation?.backOrClose?.(['settingsEntity'], { settingsView:'', settingsEntity:null, scopeTemplateView:null }, { source:'scope-template-close' });
          drawList();
        };
        paneScopeTemplates.querySelector('[data-scope-back]')?.addEventListener('click', goBack);
        paneScopeTemplates.querySelector('[data-scope-disable]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          if (!await saveScopeDraft() || artifactHandle && !await artifactHandle.canLeave()) return;
          if (!window.confirm(((v0) => globalThis.PlatformLanguage?.text("settings","m_00162184bb2cf4",`Disable "${v0}"? Existing projects and history will be preserved.`,{v0}) ?? `Disable "${v0}"? Existing projects and history will be preserved.`)(template.name || template.id))) return;
          button.disabled = true;
          try { await saveScopeAvailability(template.id, false); showToast((globalThis.PlatformLanguage?.text("settings","m_ae41b594b9f4cf","Project scope disabled") ?? "Project scope disabled"), (globalThis.PlatformLanguage?.text("settings","m_9845efc72b7e4b","It is now available in the scope library.") ?? "It is now available in the scope library."), true); drawList(); }
          catch (error) { button.disabled = false; showToast((globalThis.PlatformLanguage?.text("settings","m_fb38136de4f8a2","Could not disable scope") ?? "Could not disable scope"), error?.message || 'Please try again.', false); }
        });
        const jsonInput = paneScopeTemplates.querySelector('[data-scope-json]');
        jsonInput?.addEventListener('input', () => {
          markDirty();
          const state = paneScopeTemplates.querySelector('[data-scope-json-state]');
          try { draftDefinition = JSON.parse(jsonInput.value); state.textContent = (globalThis.PlatformLanguage?.text("settings","m_b56f31932be2d3","Valid JSON") ?? "Valid JSON"); state.classList.remove('bad'); }
          catch (error) { state.textContent = error?.message || 'Invalid JSON'; state.classList.add('bad'); }
        });

      };
      const load = async (showMessage = false) => {
        paneScopeTemplates.innerHTML = `<div class="cs-note"><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_ab25d3ca922f21"," Loading project scopes...") ?? " Loading project scopes...")}</div>`;
        try {
          const [result, flagsResult, routingResult, libraryResult, categoriesResult] = await Promise.all([
            window.PlatformAPI.scopes.list(orgId, branchId, { include_disabled:true, includeDisabled:true, include_archived:true, includeArchived:true }),
            window.PlatformAPI.scopes.flags ? window.PlatformAPI.scopes.flags(orgId, branchId).catch(() => null) : Promise.resolve(null),
            window.PlatformAPI.scopes.routing ? window.PlatformAPI.scopes.routing(orgId, branchId).catch(() => null) : Promise.resolve(null),
            window.PlatformAPI.scopes.library ? window.PlatformAPI.scopes.library(orgId, branchId).catch(() => null) : Promise.resolve(null),
            window.PlatformAPI.scopes.categories(orgId).catch(() => null)
          ]);
          scopeCategories = { categories:workforceArray(categoriesResult?.categories) };
          templates = Array.isArray(result?.templates) ? result.templates : [];
          libraryTemplates = Array.isArray(libraryResult?.templates) ? libraryResult.templates : templates.filter((template) => template?.definition?.metadata?.preset === true).map((template) => { const launch = workforceObject(template?.definition?.metadata?.field_launch); return { ...template, category_ids:templateCategories(template), category:workforceText(launch.category, templateCategories(template).includes('sales') ? 'Sales' : 'Production'), keywords:workforceArray(launch.keywords), suggested:launch.frequent === true, installed_count:1, enabled_count:enabledScope(template) ? 1 : 0, definition:definitionFor(template) }; });
          scopeFlagsRevision = Number(flagsResult?.revision ?? flagsResult?.configuration?.revision ?? 0) || 0;
          scopeFlags = workforceObject(flagsResult?.flags || flagsResult?.configuration?.flags || flagsResult?.scope_flags);
          routingConfig = normalizeRoutingConfig(routingResult);
          routingRevision = Number(routingResult?.routing?.revision ?? routingResult?.revision ?? 0) || 0;
          if (routingConfig.default_template_id !== UNSCOPED_ENTRY && !templates.some((template) => enabledScope(template) && template.id === routingConfig.default_template_id)) {
            routingConfig.default_template_id = templates.find((template) => enabledScope(template) && template.id === 'sales_pipeline')?.id || templates.find(enabledScope)?.id || routingConfig.default_template_id;
          }
          const routed = readSettingsRoute();
          selectedId = routed.settingsEntity.replace(/^scope:/, '') || selectedId;
          editorSection = ['details', 'boards', 'scheduling', 'developer', 'automations', 'todos', 'checklists', 'documents', 'materials', 'events', 'notifications', 'communications', 'resources', 'fields', 'calls', 'transitions', 'workflows', 'portal', 'payments', 'other', 'assistant'].includes(routed.scopeTemplateView) ? routed.scopeTemplateView : 'details';
          const selected = templates.find((item) => item.id === selectedId);
          if (selected && routed.settingsView === 'editor') { draftDefinition = definitionFor(selected); drawEditor(); }
          else if (routed.settingsView === 'library') drawAddScope();
          else if (routed.settingsView === 'create') beginScopeCreation(routed.settingsEntity.replace(/^library:/, '') || 'scratch', 'replace');
          else if (routed.settingsView === 'advanced') drawAdvanced();
          else drawList();
          if (showMessage) showToast((globalThis.PlatformLanguage?.text("settings","m_1c5bcbffd3fe03","Reloaded") ?? "Reloaded"), (globalThis.PlatformLanguage?.text("settings","m_466e8688f24c19","Project scopes refreshed.") ?? "Project scopes refreshed."), true);
        } catch (error) { paneScopeTemplates.innerHTML = `<div class="cs-note">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_0f75e9e98b3921",`Could not load project scopes. ${v0}`,{v0}) ?? `Could not load project scopes. ${v0}`)(escapeHtml(error?.message || ''))}</div>`; }
      };
      await load();
    }
    async function renderScopeFlags(){
      if (!paneScopeFlags) return;
      const orgId = currentOrgId();
      const branchId = currentBranchId();
      injectCSS('company_scope_flags', `
        .scope-flags-page{max-width:1040px;margin:0 auto;display:grid;gap:16px;padding-top:8px}
        .scope-flags-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px}
        .scope-flags-head h3{margin:0 0 4px;font-size:22px;font-weight:1000;color:#101828}
        .scope-flags-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
        .scope-flags-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
        .scope-flag-card{position:relative;display:grid;grid-template-columns:5px minmax(0,1fr) auto;gap:12px;align-items:center;border:1px solid #e4e7ec;border-radius:14px;padding:14px;background:#fff;cursor:pointer;transition:border-color .15s ease,box-shadow .15s ease,opacity .15s ease}
        .scope-flag-card:hover{border-color:#cfd4dc;box-shadow:0 8px 22px rgba(16,24,40,.06)}
        .scope-flag-card.off{opacity:.66;background:#f9fafb}
        .scope-flag-color{align-self:stretch;border-radius:999px;background:var(--scope-color,#98a2b3)}
        .scope-flag-copy{display:grid;gap:4px;min-width:0}.scope-flag-copy strong{font-size:14px;color:#101828}.scope-flag-copy span{font-size:11px;line-height:1.4;color:#667085;font-weight:750}
        .scope-flag-switch{width:44px;height:25px;border-radius:999px;background:#d0d5dd;padding:3px;display:flex;align-items:center;transition:.15s ease}.scope-flag-switch:after{content:"";width:19px;height:19px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.22);transition:.15s ease}.scope-flag-card.on .scope-flag-switch{background:var(--primary,#d93025)}.scope-flag-card.on .scope-flag-switch:after{transform:translateX(19px)}
        @media(max-width:720px){.scope-flags-head{flex-direction:column}.scope-flags-actions{justify-content:flex-start}.scope-flags-grid{grid-template-columns:1fr}}
      `);
      paneScopeFlags.innerHTML = `<div class="cs-note"><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_071e2ad2425d1e"," Loading scope flags...") ?? " Loading scope flags...")}</div>`;
      if (!orgId || !window.PlatformAPI?.scopes?.flags || !window.PlatformAPI?.scopes?.list) {
        paneScopeFlags.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_8491c36f8037f0","Scope Flags API is unavailable.") ?? "Scope Flags API is unavailable.")}</div>`;
        return;
      }
      try {
        const [flagsResult, templatesResult] = await Promise.all([
          window.PlatformAPI.scopes.flags(orgId, branchId),
          window.PlatformAPI.scopes.list(orgId, branchId, { include_disabled:true, includeDisabled:true })
        ]);
        let revision = Number(flagsResult?.revision ?? flagsResult?.configuration?.revision ?? 0) || 0;
        let flags = workforceObject(flagsResult?.flags || flagsResult?.configuration?.flags || flagsResult?.scope_flags);
        const catalogSource = flagsResult?.catalog || flagsResult?.scope_catalog || flagsResult?.templates;
        const catalogRecords = Array.isArray(catalogSource) ? catalogSource : (catalogSource && typeof catalogSource === 'object' ? Object.values(catalogSource) : []);
        const templates = (catalogRecords.length ? catalogRecords : workforceArray(templatesResult?.templates || templatesResult?.documents)).map((entry) => {
          const definition = workforceObject(entry?.definition || entry?.data);
          return { ...definition, ...entry, id: workforceText(entry?.id, definition.id), name: workforceText(entry?.name, definition.name, entry?.id) };
        }).filter((template) => template.id);
        const enabledFor = (id) => {
          const value = flags[id];
          if (typeof value === 'boolean') return value;
          if (value && typeof value === 'object') return value.enabled !== false;
          const catalogEntry = templates.find((template) => workforceText(template.id) === workforceText(id));
          if (catalogEntry && typeof catalogEntry.enabled === 'boolean') return catalogEntry.enabled;
          return true;
        };
        const draw = (statusText = '') => {
          paneScopeFlags.innerHTML = `<div class="scope-flags-page">
            <header class="scope-flags-head">
              <div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_f6edb5f58a75dd","Scope Flags") ?? "Scope Flags")}</h3><div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_803aa694692948","Choose the work templates this company offers. These choices control new proposals and resource capabilities without changing the underlying template definitions.") ?? "Choose the work templates this company offers. These choices control new proposals and resource capabilities without changing the underlying template definitions.")}</div></div>
              <div class="scope-flags-actions"><button type="button" class="cs-btn ghost" data-scope-flags-all>${(globalThis.PlatformLanguage?.htmlText("settings","m_f33bc3906ee6be","Enable all") ?? "Enable all")}</button><button type="button" class="cs-btn primary" data-scope-flags-save><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_3eea248894145b"," Save Scope Flags") ?? " Save Scope Flags")}</button></div>
            </header>
            <div class="scope-flags-grid">${String(templates.map((template) => {
              const enabled = enabledFor(template.id);
              return `<label class="scope-flag-card ${enabled ? 'on' : 'off'}" style="--scope-color:${escapeHtml(template.color || '#98a2b3')}">
                <span class="scope-flag-color"></span><span class="scope-flag-copy"><strong>${escapeHtml(template.name || template.id)}</strong><span>${escapeHtml(template.description || 'Available project scope template')}</span></span>
                <input type="checkbox" data-scope-flag="${escapeHtml(template.id)}" ${enabled ? 'checked' : ''} hidden><span class="scope-flag-switch" aria-hidden="true"></span>
              </label>`;
            }).join('') || `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_9fcd284c27613f","No scope templates are configured for this branch.") ?? "No scope templates are configured for this branch.")}</div>`)}</div>
            <div class="cs-note" data-scope-flags-status>${String(escapeHtml(statusText))}</div>
          </div>`;
          paneScopeFlags.querySelectorAll('.scope-flag-card').forEach((card) => {
            const input = card.querySelector('[data-scope-flag]');
            input?.addEventListener('change', () => {
              card.classList.toggle('on', input.checked);
              card.classList.toggle('off', !input.checked);
            });
          });
          paneScopeFlags.querySelector('[data-scope-flags-all]')?.addEventListener('click', () => {
            paneScopeFlags.querySelectorAll('[data-scope-flag]').forEach((input) => {
              input.checked = true;
              input.dispatchEvent(new Event('change'));
            });
          });
          paneScopeFlags.querySelector('[data-scope-flags-save]')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            const status = paneScopeFlags.querySelector('[data-scope-flags-status]');
            const nextFlags = {};
            paneScopeFlags.querySelectorAll('[data-scope-flag]').forEach((input) => { nextFlags[input.dataset.scopeFlag] = !!input.checked; });
            button.disabled = true;
            if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
            try {
              const result = await window.PlatformAPI.scopes.saveFlags(orgId, branchId, { expected_revision:revision, flags:nextFlags });
              revision = Number(result?.revision ?? result?.configuration?.revision ?? revision + 1) || revision + 1;
              flags = workforceObject(result?.flags || result?.configuration?.flags || nextFlags);
              window.dispatchEvent(new CustomEvent('fm:scope-flags:updated', { detail:{ revision, flags } }));
              window.dispatchEvent(new CustomEvent('fm:scope-templates:updated', { detail:{ scope_flags:flags } }));
              showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_9a58c3655b2a3b","Scope availability updated.") ?? "Scope availability updated."), true);
              draw('Saved.');
            } catch (error) {
              button.disabled = false;
              if (status) status.textContent = error?.message || 'Could not save scope flags.';
              showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), error?.message || 'Could not save scope flags.', false);
            }
          });
        };
        draw();
      } catch (error) {
        paneScopeFlags.innerHTML = `<div class="cs-note">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_36ad658d7e23ac",`Could not load scope flags. ${v0}`,{v0}) ?? `Could not load scope flags. ${v0}`)(escapeHtml(error?.message || ''))}</div>`;
      }
    }
    // ------------------------------------------------------------------
    // Developer Settings (capability registry) tab
    // ------------------------------------------------------------------
    function ensureCapabilityStyles(){
      injectCSS('company_capabilities', `
        .cap-wrap{display:flex;flex-direction:column;gap:14px}
        .cap-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
        .cap-views{display:flex;gap:4px;background:#f2f4f7;border-radius:10px;padding:4px}
        .cap-views button{border:0;background:transparent;border-radius:8px;padding:7px 14px;font-weight:850;font-size:13px;color:#475467;cursor:pointer;white-space:nowrap}
        .cap-views button.active{background:#fff;color:#1d2939;box-shadow:0 1px 2px rgba(16,24,40,.12)}
        .cap-search{flex:1;min-width:180px;max-width:340px}
        .cap-sections{display:flex;flex-direction:column;gap:16px}
        .cap-section-title{font-size:12px;font-weight:900;letter-spacing:.06em;text-transform:uppercase;color:#667085;margin:2px 0 0}
        .cap-grid{columns:340px 3;column-gap:12px}
        .cap-grid>.cap-node{break-inside:avoid;-webkit-column-break-inside:avoid;page-break-inside:avoid;width:100%;margin:0 0 12px}
        .cap-grid.cap-grid-single{columns:1}
        .cap-grid.cap-grid-single .cap-children{columns:300px;column-gap:14px;display:block}
        .cap-grid.cap-grid-single .cap-children>.cap-node{break-inside:avoid;-webkit-column-break-inside:avoid;width:100%;margin:0 0 8px}
        .cap-node{border:1px solid #e4e7ec;border-radius:12px;background:#fff;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
        .cap-node.cap-off{background:#fcfcfd}
        .cap-node-head{display:flex;align-items:flex-start;gap:10px}
        .cap-node-head .cap-info{flex:1;min-width:0}
        .cap-node-title{font-weight:900;font-size:14px;color:#1d2939;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .cap-node-desc{font-size:12px;color:#667085;font-weight:700;margin-top:2px}
        .cap-badge{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;border-radius:999px;padding:2px 8px}
        .cap-badge.on{background:#ecfdf3;color:#067647}
        .cap-badge.off{background:#f2f4f7;color:#667085}
        .cap-badge.blocked{background:#fffaeb;color:#b54708}
        .cap-badge.dirty{background:#eff8ff;color:#175cd8}
        .cap-badge.kind{background:#f9f5ff;color:#6941c6}
        .cap-badge.read{background:#f0f9ff;color:#026aa2}
        .cap-badge.write{background:#fef3f2;color:#b42318}
        .cap-req{display:flex;flex-wrap:wrap;gap:6px}
        .cap-req button{border:1px solid #e4e7ec;background:#f9fafb;border-radius:999px;font-size:11px;font-weight:800;color:#475467;padding:2px 10px;cursor:pointer}
        .cap-req button:hover{border-color:#98a2b3}
        .cap-children{display:flex;flex-direction:column;gap:8px;border-left:2px solid #eaecf0;margin-left:6px;padding-left:12px}
        .cap-children .cap-node{border-style:dashed;padding:10px 12px}
        .cap-inactive-note{font-size:11px;color:#b54708;font-weight:800}
        .cap-toggle{position:relative;flex:none;width:40px;height:22px;border-radius:999px;background:#d0d5dd;border:0;cursor:pointer;transition:background .15s}
        .cap-toggle::after{content:'';position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:left .15s}
        .cap-toggle.on{background:#12b76a}
        .cap-toggle.on::after{left:20px}
        .cap-toggle:disabled{opacity:.5;cursor:not-allowed}
        .cap-value-input{display:flex;align-items:center;gap:8px}
        .cap-value-input .cs-in{max-width:180px}
        .cap-multi{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
        .cap-multi-option{display:inline-flex;align-items:center;gap:6px;border:1px solid #e4e7ec;background:#f9fafb;border-radius:999px;font-size:11px;font-weight:800;color:#475467;padding:4px 11px;cursor:pointer}
        .cap-multi-option i{font-size:9px;opacity:0}
        .cap-multi-option.on{border-color:#12b76a;background:#ecfdf3;color:#027a48}
        .cap-multi-option.on i{opacity:1}
        .cap-multi-option:hover{border-color:#98a2b3}
        .cap-savebar{position:sticky;bottom:0;display:flex;flex-wrap:wrap;align-items:center;gap:10px;background:#1d2939;color:#fff;border-radius:12px;padding:10px 14px;box-shadow:0 8px 24px rgba(16,24,40,.25);z-index:5}
        .cap-savebar .cap-savebar-note{font-weight:850;font-size:13px;flex:1;min-width:140px}
        .cap-savebar .cs-btn.ghost{background:transparent;color:#fff;border:1px solid #98a2b3}
        .cap-savebar .cs-btn.ghost:hover{background:#344054;color:#fff;border-color:#fff}
        .cap-savebar .cs-btn.primary{background:#fff;color:#1d2939;border:1px solid #fff;box-shadow:none}
        .cap-savebar .cs-btn.primary:hover{background:#f2f4f7;color:#1d2939}
        .cap-violations{width:100%;display:flex;flex-direction:column;gap:4px}
        .cap-violations div{font-size:12px;font-weight:750;color:#fec84b}
        .cap-cards{columns:320px 3;column-gap:12px}
        .cap-cards>.cap-card{break-inside:avoid;-webkit-column-break-inside:avoid;page-break-inside:avoid;width:100%;margin:0 0 12px}
        .cap-card{border:1px solid #e4e7ec;border-radius:12px;background:#fff;padding:14px;display:flex;flex-direction:column;gap:8px}
        .cap-card h4{margin:0;font-size:14px;font-weight:900;color:#1d2939;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
        .cap-card .cap-card-desc{font-size:12px;color:#667085;font-weight:700}
        .cap-card-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:auto}
        .cap-card-actions .cs-btn{padding:6px 10px;font-size:12px}
        .cap-diff{border-top:1px dashed #e4e7ec;padding-top:8px;display:flex;flex-direction:column;gap:6px}
        .cap-diff-list{font-size:12px;font-weight:750;color:#475467;display:flex;flex-direction:column;gap:2px;max-height:160px;overflow:auto}
        .cap-form{display:flex;flex-direction:column;gap:8px;border:1px dashed #d0d5dd;border-radius:12px;padding:12px;background:#f9fafb}
        .cap-form .cap-form-row{display:flex;flex-wrap:wrap;gap:8px}
        .cap-form .cs-in{flex:1;min-width:160px}
        .cap-perm-list{display:flex;flex-direction:column;gap:6px;max-height:280px;overflow:auto;padding-right:4px}
        .cap-perm-row{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:800;color:#344054}
        .cap-perm-row input{width:16px;height:16px}
        .cap-perm-row .cap-perm-desc{font-size:11px;color:#98a2b3;font-weight:700}
        .cap-empty{padding:18px;text-align:center;color:#667085;font-weight:800;border:1px dashed #d0d5dd;border-radius:12px}
        .cap-loading{padding:20px;color:#666;font-weight:850}
        .cap-myperm-groups{columns:280px 4;column-gap:12px}
        .cap-myperm-groups>.cap-card{break-inside:avoid;-webkit-column-break-inside:avoid;page-break-inside:avoid;width:100%;margin:0 0 12px}
        .cap-modal-overlay{position:fixed;inset:0;background:rgba(16,24,40,.55);z-index:2400;display:flex;align-items:center;justify-content:center;padding:20px}
        .cap-modal{background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(16,24,40,.35);width:100%;max-width:600px;max-height:min(84vh,760px);display:flex;flex-direction:column;overflow:hidden}
        .cap-modal-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid #e4e7ec}
        .cap-modal-head h4{margin:0;font-size:15px;font-weight:900;color:#1d2939;flex:1}
        .cap-modal-close{border:0;background:#f2f4f7;border-radius:8px;width:30px;height:30px;font-weight:900;color:#475467;cursor:pointer}
        .cap-modal-body{padding:16px 18px;overflow:auto;display:flex;flex-direction:column;gap:10px}
        .cap-modal-foot{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;padding:12px 18px;border-top:1px solid #e4e7ec;background:#f9fafb}
        .cap-diff-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
        .cap-diff-columns h5{margin:0 0 6px;font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:.05em;color:#667085}
        .cap-diff-columns ul{margin:0;padding:0;list-style:none;font-size:12px;font-weight:750;color:#475467;display:flex;flex-direction:column;gap:3px}
        @media (max-width:640px){
          .cap-grid,.cap-cards,.cap-myperm-groups{columns:1}
          .cap-search{max-width:none}
          .cap-modal-overlay{padding:0;align-items:stretch}
          .cap-modal{max-width:none;max-height:none;border-radius:0}
        }
      `);
    }
    function closeCapModal(){
      document.getElementById('capModalOverlay')?.remove();
      document.removeEventListener('keydown', capModalEscHandler);
    }
    function capModalEscHandler(event){
      if (event.key === 'Escape') closeCapModal();
    }
    /**
     * Overlay modal for capability flows (preset diffs, set editors). Content
     * never expands in-grid, so cards around it keep their place.
     */
    function capModal(title, bodyHtml, footHtml = ''){
      closeCapModal();
      const overlay = document.createElement('div');
      overlay.className = 'cap-modal-overlay';
      overlay.id = 'capModalOverlay';
      overlay.innerHTML = `
        <div class="cap-modal" role="dialog" aria-modal="true" aria-label="${String(escapeHtml(title))}">
          <div class="cap-modal-head">
            <h4>${String(escapeHtml(title))}</h4>
            <button type="button" class="cap-modal-close" data-cap-modal-close aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}">${(globalThis.PlatformLanguage?.htmlText("settings","m_dd0c616953d455","&times;") ?? "&times;")}</button>
          </div>
          <div class="cap-modal-body">${String(bodyHtml)}</div>
          ${String(footHtml ? `<div class="cap-modal-foot">${footHtml}</div>` : '')}
        </div>
      `;
      overlay.addEventListener('click', (event) => { if (event.target === overlay) closeCapModal(); });
      overlay.querySelector('[data-cap-modal-close]')?.addEventListener('click', closeCapModal);
      document.addEventListener('keydown', capModalEscHandler);
      document.body.appendChild(overlay);
      return overlay;
    }
    function capValueNodes(capState){
      return (capState.definitions || []).filter((node) => node.stores_value !== false && node.kind !== 'permission' && !String(node.key || '').startsWith('equipment.'));
    }
    function capPermissionNodes(capState){
      return (capState.definitions || []).filter((node) => node.kind === 'permission');
    }
    function capNodeByKey(capState, key){
      return capState.definitions_by_key?.[key] || null;
    }
    function capDraftValues(capState){
      return { ...(capState.raw || {}), ...(capabilityUi.draft || {}) };
    }
    function capDraftValue(capState, key){
      if (Object.prototype.hasOwnProperty.call(capabilityUi.draft, key)) return capabilityUi.draft[key];
      return capState.raw?.[key];
    }
    function capSetDraft(capState, key, value){
      const rawValue = capState.raw?.[key];
      const same = typeof value === 'number' ? Number(rawValue) === value : rawValue === value;
      if (same) delete capabilityUi.draft[key];
      else capabilityUi.draft[key] = value;
    }
    function capTopAppLabel(capState, node){
      const rootKey = (node.ancestors || [])[0] || (node.parent ? node.parent : '');
      const root = rootKey ? capNodeByKey(capState, rootKey) : null;
      return root ? root.label : 'General';
    }
    function capMatchesSearch(node, query){
      if (!query) return true;
      const haystack = `${node.key} ${node.label} ${node.description}`.toLowerCase();
      return haystack.includes(query);
    }
    function capNodeVisible(capState, node, query, childrenIndex){
      if (capMatchesSearch(node, query)) return true;
      return (childrenIndex[node.key] || []).some((child) => capNodeVisible(capState, child, query, childrenIndex));
    }
    function appLocationCatalog(){
      const runtime = window.FirstMateEmbeddableApps;
      if (!runtime?.listApps) return [];
      const seen = new Set();
      return runtime.listApps({ surface:'portal_tab', source:'app-locations', chrome:'tab' })
        .filter((meta) => {
          const app = meta?.app || {};
          const id = String(meta?.id || app.id || '').trim();
          if (!id || id === 'portal.company_settings' || seen.has(id)) return false;
          if (!(app.kind === 'portal_tab' || meta?.surfaces?.includes?.('portal_tab'))) return false;
          seen.add(id);
          return true;
        })
        .map((meta) => {
          const app = meta.app || {};
          return {
            id:String(meta.id || app.id || '').trim(),
            title:String(meta.title || meta.label || app.title || app.label || meta.id || '').trim(),
            icon:String(meta.icon || app.icon || 'fa-circle').trim(),
            order:Number.isFinite(meta.order) ? meta.order : (Number.isFinite(app.order) ? app.order : 1000),
            settingsTabId:String(app.settingsTabId || '').trim()
          };
        })
        .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    }
    // The full-size counterpart of the More Apps menu: every discoverable app
    // (on or off) rendered from Portal.appCatalog. Cards open the shared app
    // detail modal, which handles Add / Turn Off.
    function renderManageApps(target){
      if (!target) return;
      const catalog = window.Portal?.appCatalog?.list?.() || [];
      injectCSS('manage_apps', `
        .manage-apps{display:grid;gap:16px}.manage-apps-head h3{margin:0;font-size:18px;color:#101828}.manage-apps-head p{margin:5px 0 0;color:#667085;font-size:12px;font-weight:750;line-height:1.45}
        .manage-apps-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
        .manage-app-card{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:12px;align-items:start;padding:14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;cursor:pointer;transition:.14s ease;text-align:left}
        .manage-app-card:hover,.manage-app-card:focus-visible{border-color:#d0d5dd;box-shadow:0 2px 8px rgba(16,24,40,.06);outline:none}
        .manage-app-icon{width:52px;height:52px;border-radius:13px;background:#f1f3f5;display:grid;place-items:center;font-size:22px;color:#667085}
        .manage-app-copy strong{display:block;color:#344054;font-size:13px}
        .manage-app-status{display:inline-block;margin-top:4px;padding:2px 7px;border-radius:999px;background:#f2f4f7;color:#667085;font-size:9px;font-weight:900;text-transform:uppercase;letter-spacing:.04em}
        .manage-app-status.on{background:#ecfdf3;color:#067647}
        .manage-app-status.setup-required{background:#fef3f2;color:#b42318}.manage-app-status.setup-progress{background:#fffaeb;color:#b54708}.manage-app-status.setup-optional{background:#eff8ff;color:#175cd3}
        .manage-app-copy p{margin:7px 0 0;color:#98a2b3;font-size:11px;font-weight:700;line-height:1.45;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
      `);
      target.innerHTML = `
        <section class="manage-apps">
          <header class="manage-apps-head"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_4d4f031a019ad9","Manage My Apps") ?? "Manage My Apps")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_5c531e1977f96a","Everything available to your organization. Add apps to start using them, or turn off the ones you don't need.") ?? "Everything available to your organization. Add apps to start using them, or turn off the ones you don't need.")}</p></header>
          <div class="manage-apps-grid">${String(catalog.map((entry) => {
            const setup = entry.setup || {};
            const setupIncomplete = entry.enabled && setup.mode !== 'none' && setup.status !== 'complete' && setup.launchable;
            const statusLabel = !entry.enabled ? 'Available'
              : (setup.mode === 'required' && setup.status !== 'complete' ? (setup.status === 'in_progress' ? 'Setup in progress' : 'Setup required')
                : (setup.mode === 'optional' && setup.status !== 'complete' ? 'Optional setup' : 'On'));
            const statusClass = !entry.enabled ? '' : (setup.mode === 'required' && setup.status !== 'complete' ? (setup.status === 'in_progress' ? 'setup-progress' : 'setup-required') : (setup.mode === 'optional' && setup.status !== 'complete' ? 'setup-optional' : 'on'));
            const actionLabel = !entry.enabled ? 'Add' : (setupIncomplete ? (setup.status === 'in_progress' ? 'Continue Setup' : 'Set Up') : (setup.status === 'complete' && setup.launchable ? 'Review Setup' : 'Turn Off'));
            const action = entry.enabled && setup.launchable && (setupIncomplete || setup.status === 'complete') ? 'setup' : (entry.enabled ? 'remove' : 'add');
            return `
            <article class="manage-app-card" data-manage-app="${escapeHtml(entry.key)}" role="button" tabindex="0" aria-label="${escapeHtml(entry.label)}">
              <span class="manage-app-icon"><i class="fas ${escapeHtml(entry.icon)}" aria-hidden="true"></i></span>
              <div class="manage-app-copy">
                <strong>${escapeHtml(entry.label)}</strong>
                <span class="manage-app-status ${statusClass}">${statusLabel}</span>
                <p>${escapeHtml(entry.description)}</p>
              </div>
              <button type="button" class="cs-btn ${entry.enabled ? 'ghost' : ''}" data-manage-app-action="${action}" data-manage-app-key="${escapeHtml(entry.key)}" tabindex="-1">${actionLabel}</button>
            </article>`;
          }).join('') || `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_39239cb31c7b5e","No apps are available for this organization.") ?? "No apps are available for this organization.")}</div>`)}</div>
        </section>`;
      const openAppModal = (key) => window.Portal?.appCatalog?.open?.(key, { source:'manage-apps', onChange: () => renderAppFlags() });
      target.querySelectorAll('[data-manage-app]').forEach((card) => {
        card.addEventListener('click', () => openAppModal(card.dataset.manageApp));
        card.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openAppModal(card.dataset.manageApp); }
        });
      });
      target.querySelectorAll('[data-manage-app-action="setup"]').forEach((button) => button.addEventListener('click', (event) => {
        event.stopPropagation();
        window.Portal?.appSetup?.run?.(button.dataset.manageAppKey, { mode:'manage', source:'manage-apps' }).catch((error) => window.PlatformUI?.showToast?.(error?.message || 'Could not open setup.'));
      }));
      if (!renderManageApps.setupListenerBound) {
        renderManageApps.setupListenerBound = true;
        window.addEventListener('fm:app-setup:updated', () => {
          if (capabilityUi.view === 'manage_apps' && paneAppFlags?.isConnected) renderAppFlags();
        });
      }
    }
    function renderAppLocations(target){
      if (!target) return;
      const flagState = window.Portal?.appFlags?.current?.();
      if (!flagState) {
        target.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_10076ff4561396","Loading app locations...") ?? "Loading app locations...")}</div>`;
        window.Portal?.appFlags?.load?.().then(() => renderAppLocations(target)).catch(() => {
          target.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_b0b3889ea8996d","Could not load app locations.") ?? "Could not load app locations.")}</div>`;
        });
        return;
      }
      const placements = flagState.app_placements || {};
      const apps = appLocationCatalog();
      injectCSS('app_locations', `
        .app-locations{display:grid;gap:16px}.app-locations-head h3{margin:0;font-size:18px;color:#101828}.app-locations-head p{margin:5px 0 0;color:#667085;font-size:12px;font-weight:750;line-height:1.45}
        .app-location-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.app-location-row{display:grid;gap:12px;align-content:start;padding:14px;border:1px solid #e4e7ec;border-radius:12px;background:#fff}
        .app-location-app{display:flex;align-items:center;gap:10px;min-width:0}.app-location-app>i{width:28px;color:#667085;text-align:center}.app-location-app strong{display:block;color:#344054;font-size:12px}.app-location-app small{display:block;margin-top:2px;color:#98a2b3;font-size:9px;font-weight:750}
        .app-location-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3px;padding:3px;border:1px solid #d0d5dd;border-radius:9px;background:#f9fafb}.app-location-option{min-width:0;height:32px;border:0;border-radius:6px;background:transparent;padding:0 6px;color:#667085;font:850 10px/1.1 inherit;cursor:pointer;white-space:nowrap}.app-location-option:hover:not(:disabled){background:#fff;color:#344054}.app-location-option.active{background:#fff;color:#101828;box-shadow:0 1px 3px rgba(16,24,40,.14)}.app-location-option:disabled{cursor:default;opacity:.42}.app-location-status{min-height:16px;color:#667085;font-size:10px;font-weight:800}
        @media(max-width:900px){.app-location-list{grid-template-columns:1fr}}
      `);
      target.innerHTML = `
        <section class="app-locations">
          <header class="app-locations-head"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_536d6b65f599fc","App Locations") ?? "App Locations")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_0407c7a762a186","Choose where each full app appears for this organization.") ?? "Choose where each full app appears for this organization.")}</p></header>
          <div class="app-location-list">${String(apps.map((app) => {
            const configured = placements[app.id] || 'sidebar';
            // 'more' is a legacy placement (the More Apps menu is now the
            // add-apps catalog); it projects onto the sidebar.
            const current = configured === 'more' ? 'sidebar' : configured;
            const locationButton = (placement, label, available = true) => `<button type="button" class="app-location-option ${current === placement ? 'active' : ''}" data-app-location="${escapeHtml(app.id)}" data-placement="${placement}" aria-pressed="${current === placement ? 'true' : 'false'}" ${available ? '' : 'data-unavailable disabled'}>${label}</button>`;
            return `<article class="app-location-row">
              <span class="app-location-app"><i class="fas ${escapeHtml(app.icon)}" aria-hidden="true"></i><span><strong>${escapeHtml(app.title)}</strong><small>${escapeHtml(app.id)}</small></span></span>
              <span class="app-location-options" role="group" aria-label="${((v3) => globalThis.PlatformLanguage?.htmlText("settings","m_cf464174e488f8",`Location for ${v3}`,{v3}) ?? `Location for ${v3}`)(escapeHtml(app.title))}">
                ${locationButton('sidebar', 'Left column')}
                ${locationButton('settings', 'Settings', !!app.settingsTabId)}
              </span>
            </article>`;
          }).join('') || `<div class="cs-note" style="padding:14px">${(globalThis.PlatformLanguage?.htmlText("settings","m_0e0816cc65cb74","No full apps are available for this organization.") ?? "No full apps are available for this organization.")}</div>`)}</div>
          <div class="app-location-status" data-app-location-status></div>
        </section>`;
      target.querySelectorAll('[data-app-location][data-placement]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (button.disabled || button.classList.contains('active')) return;
          const status = target.querySelector('[data-app-location-status]');
          const next = { ...(window.Portal?.appFlags?.current?.()?.app_placements || {}) };
          const appId = button.dataset.appLocation;
          const rowButtons = [...target.querySelectorAll(`[data-app-location="${CSS.escape(appId)}"]`)];
          const previous = rowButtons.find((control) => control.classList.contains('active'))?.dataset.placement || '';
          next[appId] = button.dataset.placement;
          rowButtons.forEach((control) => {
            const active = control === button;
            control.classList.toggle('active', active);
            control.setAttribute('aria-pressed', String(active));
          });
          target.querySelectorAll('[data-app-location]').forEach((control) => { control.disabled = true; });
          if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
          try {
            await window.Portal?.appFlags?.updatePlacements?.(next);
            if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_47bbabb50774cf","Saved.") ?? "Saved.");
          } catch (error) {
            if (status) status.textContent = error?.message || 'Could not save app locations.';
            rowButtons.forEach((control) => {
              const active = control.dataset.placement === previous;
              control.classList.toggle('active', active);
              control.setAttribute('aria-pressed', String(active));
            });
          } finally {
            target.querySelectorAll('[data-app-location]').forEach((control) => { control.disabled = control.hasAttribute('data-unavailable'); });
          }
        });
      });
    }
    function renderAppFlags(){
      if (!paneAppFlags) return;
      ensureCapabilityStyles();
      const capState = window.Portal?.capabilities?.current?.();
      if (!capState) {
        paneAppFlags.innerHTML = `<div class="cap-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_fd5e232ee96d03","Loading features…") ?? "Loading features…")}</div>`;
        window.Portal?.capabilities?.load?.()
          .then(() => renderAppFlags())
          .catch((error) => {
            paneAppFlags.innerHTML = `<div class="cs-note">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_58a7fbfbf6ef58",`Could not load features. ${v0}`,{v0}) ?? `Could not load features. ${v0}`)(escapeHtml(error?.message || ''))}</div>`;
          });
        return;
      }
      const routedCapView = readSettingsRoute().settingsView;
      if (['features', 'manage_apps', 'app_locations', 'presets', 'permissions'].includes(routedCapView)) capabilityUi.view = routedCapView;
      const view = capabilityUi.view;
      paneAppFlags.innerHTML = `
        <div class="cs-section cap-wrap">
          <div>
            <h3>${(globalThis.PlatformLanguage?.htmlText("settings","developer_settings_title","Developer Settings") ?? "Developer Settings")}</h3>
            <p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_fafd60cc144cf8","Apps, features, and settings for this organization. Dependencies resolve automatically: anything whose requirements are off stays off until they are met.") ?? "Apps, features, and settings for this organization. Dependencies resolve automatically: anything whose requirements are off stays off until they are met.")}</p>
          </div>
          <div class="cap-toolbar">
            <div class="cap-views">
              <button type="button" data-cap-view="features" class="${String(view === 'features' ? 'active' : '')}">${(globalThis.PlatformLanguage?.htmlText("settings","developer_settings_title","Developer Settings") ?? "Developer Settings")}</button>
              <button type="button" data-cap-view="manage_apps" class="${String(view === 'manage_apps' ? 'active' : '')}">${(globalThis.PlatformLanguage?.htmlText("settings","m_4d4f031a019ad9","Manage My Apps") ?? "Manage My Apps")}</button>
              <button type="button" data-cap-view="app_locations" class="${String(view === 'app_locations' ? 'active' : '')}">${(globalThis.PlatformLanguage?.htmlText("settings","m_536d6b65f599fc","App Locations") ?? "App Locations")}</button>
              <button type="button" data-cap-view="presets" class="${String(view === 'presets' ? 'active' : '')}">${(globalThis.PlatformLanguage?.htmlText("settings","m_2b261343a7bbd4","Presets") ?? "Presets")}</button>
              <button type="button" data-cap-view="permissions" class="${String(view === 'permissions' ? 'active' : '')}">${(globalThis.PlatformLanguage?.htmlText("settings","m_9864b866a47464","Permission Sets") ?? "Permission Sets")}</button>
            </div>
            ${String(view === 'features' ? `<input class="cs-in cap-search" type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_05ab2afef176e7","Search features…") ?? "Search features…")}" value="${escapeHtml(capabilityUi.search)}" data-cap-search>` : '')}
            <button class="cs-btn ghost" type="button" data-cap-reload><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_99dd7eb1fa4719"," Reload") ?? " Reload")}</button>
          </div>
          <div data-cap-body></div>
        </div>
      `;
      paneAppFlags.querySelectorAll('[data-cap-view]').forEach((button) => button.addEventListener('click', () => {
        capabilityUi.view = button.dataset.capView;
        if (!window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'app_flags', settingsView:button.dataset.capView === 'features' ? '' : button.dataset.capView, settingsEntity:'' }, { history:'push', source:'capability-view', ownedKeys:['settingsView'] });
        renderAppFlags();
      }));
      paneAppFlags.querySelector('[data-cap-reload]')?.addEventListener('click', async () => {
        capabilityUi.access = null;
        if (capabilityUi.view === 'app_locations') await window.Portal?.appFlags?.load?.({ refresh: true }).catch(() => null);
        else await window.Portal?.capabilities?.load?.({ refresh: true }).catch(() => null);
        renderAppFlags();
      });
      const searchInput = paneAppFlags.querySelector('[data-cap-search]');
      if (searchInput) {
        searchInput.addEventListener('input', () => {
          capabilityUi.search = String(searchInput.value || '');
          renderCapabilityBody();
        });
      }
      renderCapabilityBody();
      function renderCapabilityBody(){
        const body = paneAppFlags.querySelector('[data-cap-body]');
        if (!body) return;
        if (capabilityUi.view === 'manage_apps') return renderManageApps(body);
        if (capabilityUi.view === 'app_locations') return renderAppLocations(body);
        if (capabilityUi.view === 'presets') return renderCapabilityPresets(body, capState);
        if (capabilityUi.view === 'permissions') return renderCapabilityPermissions(body, capState);
        return renderCapabilityFeatures(body, capState);
      }
    }
    function renderCapabilityFeatures(body, capState){
      const query = capabilityUi.search.trim().toLowerCase();
      const valueNodes = capValueNodes(capState);
      const childrenIndex = {};
      valueNodes.forEach((node) => {
        if (!node.parent) return;
        if (!childrenIndex[node.parent]) childrenIndex[node.parent] = [];
        childrenIndex[node.parent].push(node);
      });
      const draftValues = capDraftValues(capState);
      const resolution = window.Portal?.capabilities?.resolveDraft?.(capState.definitions, draftValues) || { effective_by_key: {}, reasons: {} };
      const dirtyKeys = Object.keys(capabilityUi.draft);
      const topLevel = valueNodes.filter((node) => !node.parent || !valueNodes.some((candidate) => candidate.key === node.parent));
      // Sections come from the registry (node.category); section display order
      // follows registration order of each section's first node, so future
      // nodes slot in without any UI edits.
      const sections = [];
      const sectionIndex = {};
      topLevel.forEach((node) => {
        const title = node.category || (node.kind === 'app' ? 'More Apps' : 'Other Settings');
        if (!(title in sectionIndex)) {
          sectionIndex[title] = sections.length;
          sections.push({ title, nodes: [] });
        }
        sections[sectionIndex[title]].nodes.push(node);
      });
      const labelFor = (key) => capNodeByKey(capState, key)?.label || key;
      const renderNode = (node, depth) => {
        if (!capNodeVisible(capState, node, query, childrenIndex)) return '';
        const draftValue = capDraftValue(capState, node.key);
        const type = node.type || 'boolean';
        const effectiveOn = resolution.effective_by_key[node.key] === true;
        const reason = resolution.reasons[node.key] || '';
        const dirty = Object.prototype.hasOwnProperty.call(capabilityUi.draft, node.key);
        const rawOn = type === 'boolean' ? draftValue !== false : true;
        const blocked = rawOn && !effectiveOn && reason && reason !== 'flag_disabled';
        const blockedDep = reason.startsWith('requires ') ? reason.slice(9) : '';
        const crossRequires = (node.requires || []).filter((requirement) => requirement !== node.parent);
        const children = (childrenIndex[node.key] || []);
        let control = '';
        let multiControl = '';
        if (type === 'boolean') {
          control = ("<button type=\"button\" class=\"cap-toggle " + String(rawOn ? 'on' : '') + "\" data-cap-toggle=\"" + String(escapeHtml(node.key)) + "\" aria-label=\"" + ((v2) => globalThis.PlatformLanguage?.text("settings","m_c0271fee4e315c",`Toggle ${v2}`,{v2}) ?? `Toggle ${v2}`)(escapeHtml(node.label)) + "\" aria-pressed=\"" + String(rawOn ? 'true' : 'false') + "\"></button>");
        } else if (type === 'number') {
          control = `<span class="cap-value-input"><input class="cs-in" type="number" data-cap-number="${escapeHtml(node.key)}" min="${escapeHtml(node.min ?? '')}" step="${escapeHtml(node.step ?? '1')}" value="${escapeHtml(draftValue ?? node.default ?? 0)}"></span>`;
        } else if (type === 'multi_select') {
          // Comma-separated string of option values, toggled as chips.
          const options = Array.isArray(node.options) ? node.options : [];
          const selected = new Set(String(draftValue ?? node.default ?? '').split(',').map((part) => part.trim()).filter(Boolean));
          multiControl = `<div class="cap-multi" data-cap-multi="${escapeHtml(node.key)}">${options.map((option) => {
            const optionValue = Array.isArray(option) ? option[0] : option;
            const optionLabel = Array.isArray(option) ? option[1] : option;
            const on = selected.has(String(optionValue));
            return `<button type="button" class="cap-multi-option ${on ? 'on' : ''}" data-cap-multi-option="${escapeHtml(optionValue)}" aria-pressed="${on ? 'true' : 'false'}"><i class="fas fa-check"></i>${escapeHtml(optionLabel)}</button>`;
          }).join('')}</div>`;
        } else {
          const options = Array.isArray(node.options) ? node.options : [];
          control = `<span class="cap-value-input"><select class="cs-in" data-cap-select="${escapeHtml(node.key)}">${options.map((option) => {
            const optionValue = Array.isArray(option) ? option[0] : option;
            const optionLabel = Array.isArray(option) ? option[1] : option;
            return `<option value="${escapeHtml(optionValue)}" ${String(draftValue ?? node.default) === String(optionValue) ? 'selected' : ''}>${escapeHtml(optionLabel)}</option>`;
          }).join('')}</select></span>`;
        }
        const badges = [
          type === 'boolean' ? `<span class="cap-badge ${effectiveOn ? 'on' : 'off'}">${effectiveOn ? 'On' : 'Off'}</span>` : '',
          blocked ? ("<span class=\"cap-badge blocked\" title=\"" + String(escapeHtml(reason)) + "\">" + ((v1) => globalThis.PlatformLanguage?.text("settings","m_626b83b215aa4e",`Waiting on ${v1}`,{v1}) ?? `Waiting on ${v1}`)(escapeHtml(labelFor(blockedDep) || reason)) + "</span>") : '',
          dirty ? `<span class="cap-badge dirty">${(globalThis.PlatformLanguage?.htmlText("settings","m_0d897f67e96343","Unsaved") ?? "Unsaved")}</span>` : '',
          depth === 0 && node.kind === 'app' ? `<span class="cap-badge kind">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf04168685f1aa","App") ?? "App")}</span>` : ''
        ].filter(Boolean).join('');
        return `
          <div class="cap-node ${effectiveOn ? '' : 'cap-off'}" data-cap-node="${escapeHtml(node.key)}">
            <div class="cap-node-head">
              <div class="cap-info">
                <div class="cap-node-title">${escapeHtml(node.label)} ${badges}</div>
                ${node.description ? `<div class="cap-node-desc">${escapeHtml(node.description)}</div>` : ''}
              </div>
              ${control}
            </div>
            ${multiControl}
            ${crossRequires.length ? `<div class="cap-req">${crossRequires.map((requirement) => `<button type="button" data-cap-focus="${String(escapeHtml(requirement))}"><i class="fas fa-link"></i>${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_f91a3ed884be7a",` Requires ${v1}`,{v1}) ?? ` Requires ${v1}`)(escapeHtml(labelFor(requirement)))}</button>`).join('')}</div>` : ''}
            ${children.length ? `
              ${!effectiveOn && type === 'boolean' ? `<div class="cap-inactive-note">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_34a728220e520e",`Sub-features stay inactive while ${v0} is off.`,{v0}) ?? `Sub-features stay inactive while ${v0} is off.`)(escapeHtml(node.label))}</div>` : ''}
              <div class="cap-children">${children.map((child) => renderNode(child, depth + 1)).join('')}</div>
            ` : ''}
          </div>
        `;
      };
      const sectionsHtml = sections.map((section) => {
        const rendered = section.nodes.map((node) => renderNode(node, 0)).filter(Boolean);
        if (!rendered.length) return '';
        // A lone card gets the full row so its nested children can flow into
        // columns instead of leaving the rest of the row empty.
        return `
          <div class="cap-section-title">${escapeHtml(section.title)}</div>
          <div class="cap-grid ${rendered.length === 1 ? 'cap-grid-single' : ''}">${rendered.join('')}</div>
        `;
      }).filter(Boolean).join('');
      body.innerHTML = `
        <div class="cap-sections" data-settings-autosave="off">
          ${sectionsHtml}
          ${!sectionsHtml ? `<div class="cap-empty">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_140b21df39aab8",`No features match "${v0}".`,{v0}) ?? `No features match "${v0}".`)(escapeHtml(capabilityUi.search))}</div>` : ''}
          ${dirtyKeys.length ? `
            <div class="cap-savebar">
              <span class="cap-savebar-note">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_6493550710bc40",`${v0} unsaved ${v1}`,{v0,v1}) ?? `${v0} unsaved ${v1}`)(dirtyKeys.length,dirtyKeys.length === 1 ? 'change' : 'changes')}</span>
              <button class="cs-btn ghost" type="button" data-cap-discard>${(globalThis.PlatformLanguage?.htmlText("settings","m_4ab5419992b0f7","Discard") ?? "Discard")}</button>
              <button class="cs-btn primary" type="button" data-cap-save><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_7a98b2e4a838fe"," Save Changes") ?? " Save Changes")}</button>
              <div class="cap-violations" data-cap-violations></div>
            </div>
          ` : ''}
        </div>
      `;
      body.querySelectorAll('[data-cap-toggle]').forEach((button) => button.addEventListener('click', () => {
        const key = button.dataset.capToggle;
        const current = capDraftValue(capState, key);
        capSetDraft(capState, key, current === false);
        renderCapabilityFeatures(body, capState);
      }));
      body.querySelectorAll('[data-cap-number]').forEach((input) => input.addEventListener('change', () => {
        capSetDraft(capState, input.dataset.capNumber, Number(input.value || 0));
        renderCapabilityFeatures(body, capState);
      }));
      body.querySelectorAll('[data-cap-select]').forEach((select) => select.addEventListener('change', () => {
        capSetDraft(capState, select.dataset.capSelect, String(select.value || ''));
        renderCapabilityFeatures(body, capState);
      }));
      body.querySelectorAll('[data-cap-multi] [data-cap-multi-option]').forEach((button) => button.addEventListener('click', () => {
        const key = button.closest('[data-cap-multi]')?.dataset.capMulti || '';
        const node = capNodeByKey(capState, key) || {};
        const current = String(capDraftValue(capState, key) ?? node.default ?? '');
        const parts = new Set(current.split(',').map((part) => part.trim()).filter(Boolean));
        const value = button.dataset.capMultiOption;
        if (parts.has(value)) parts.delete(value);
        else parts.add(value);
        capSetDraft(capState, key, [...parts].join(','));
        renderCapabilityFeatures(body, capState);
      }));
      body.querySelectorAll('[data-cap-focus]').forEach((button) => button.addEventListener('click', () => {
        const target = body.querySelector(`[data-cap-node="${CSS.escape(button.dataset.capFocus)}"]`);
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.style.outline = '2px solid #2e90fa';
        setTimeout(() => { target.style.outline = ''; }, 1600);
      }));
      body.querySelector('[data-cap-discard]')?.addEventListener('click', () => {
        capabilityUi.draft = {};
        renderCapabilityFeatures(body, capState);
      });
      body.querySelector('[data-cap-save]')?.addEventListener('click', async () => {
        const saveButton = body.querySelector('[data-cap-save]');
        const violationsEl = body.querySelector('[data-cap-violations]');
        try {
          saveButton.disabled = true;
          saveButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving…';
          const result = await window.Portal.capabilities.update({ ...capabilityUi.draft });
          capabilityUi.draft = {};
          const violations = result?.violations || [];
          if (violations.length && violationsEl) {
            violationsEl.innerHTML = violations.map((violation) => `<div>${escapeHtml(violation.message)}</div>`).join('');
          }
          showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_3ede38b33c7caa","Features updated.") ?? "Features updated."), true);
          renderAppFlags();
        } catch (error) {
          saveButton.disabled = false;
          saveButton.innerHTML = '<i class="fas fa-save"></i> Save Changes';
          if (violationsEl) violationsEl.innerHTML = `<div>${escapeHtml(error?.message || 'Could not save features.')}</div>`;
          showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), error?.message || 'Could not save features.', false);
        }
      });
    }
    function capPresetTargetValues(capState, preset){
      const target = {};
      capValueNodes(capState).forEach((node) => {
        const type = node.type || 'boolean';
        if (Object.prototype.hasOwnProperty.call(preset.values || {}, node.key)) target[node.key] = preset.values[node.key];
        else target[node.key] = type === 'boolean' ? false : node.default;
      });
      return target;
    }
    function capPresetDiff(capState, preset){
      const target = capPresetTargetValues(capState, preset);
      const raw = capState.raw || {};
      const enable = [];
      const disable = [];
      const change = [];
      capValueNodes(capState).forEach((node) => {
        const current = Object.prototype.hasOwnProperty.call(raw, node.key) ? raw[node.key] : node.default;
        const next = target[node.key];
        if ((node.type || 'boolean') === 'boolean') {
          if (current !== false && next === false) disable.push(node);
          if (current === false && next !== false) enable.push(node);
        } else if (String(current) !== String(next)) {
          change.push({ node, from: current, to: next });
        }
      });
      return { enable, disable, change, target };
    }
    function openPresetApplyModal(capState, preset){
      const diff = capPresetDiff(capState, preset);
      const changed = diff.enable.length + diff.disable.length + diff.change.length;
      const column = (title, items) => items.length ? `
        <div>
          <h5>${escapeHtml(title)} (${items.length})</h5>
          <ul>${items.join('')}</ul>
        </div>
      ` : '';
      const overlay = capModal(
        `Apply "${preset.name}"`,
        `
          <div class="cap-card-desc">${((v0,v1) => globalThis.PlatformLanguage?.htmlText("settings","m_649a46a7377444",`${v0} ${v1} to this organization's features. Nothing is saved until you confirm.`,{v0,v1}) ?? `${v0} ${v1} to this organization's features. Nothing is saved until you confirm.`)(changed,changed === 1 ? 'change' : 'changes')}</div>
          <div class="cap-diff-columns">
            ${String(column('Turning on', diff.enable.map((node) => `<li style="color:#067647">+ ${escapeHtml(node.label)}</li>`)))}
            ${String(column('Turning off', diff.disable.map((node) => `<li style="color:#b42318">− ${escapeHtml(node.label)}</li>`)))}
            ${String(column('Value changes', diff.change.map((entry) => `<li>${escapeHtml(entry.node.label)}: ${escapeHtml(entry.from)} → ${escapeHtml(entry.to)}</li>`)))}
          </div>
        `,
        `
          <button class="cs-btn ghost" type="button" data-cap-modal-cancel>${(globalThis.PlatformLanguage?.htmlText("settings","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          <button class="cs-btn primary" type="button" data-cap-modal-apply><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_5b225f1281ed82"," Confirm &amp; Apply") ?? " Confirm &amp; Apply")}</button>
        `
      );
      overlay.querySelector('[data-cap-modal-cancel]')?.addEventListener('click', closeCapModal);
      overlay.querySelector('[data-cap-modal-apply]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        try {
          button.disabled = true;
          button.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Applying…';
          const result = await window.Portal.capabilities.presets.apply(preset.id);
          capabilityUi.draft = {};
          closeCapModal();
          const violations = result?.violations || [];
          showToast((globalThis.PlatformLanguage?.text("settings","m_faddb6e6924caf","Preset applied") ?? "Preset applied"), violations.length ? `Applied with ${violations.length} dependency warning(s).` : 'Organization features updated.', true);
          renderAppFlags();
        } catch (error) {
          button.disabled = false;
          button.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Confirm &amp; Apply';
          showToast((globalThis.PlatformLanguage?.text("settings","m_1973845e1a668d","Apply failed") ?? "Apply failed"), error?.message || 'Could not apply the preset.', false);
        }
      });
    }
    function openPresetCreateModal(){
      const overlay = capModal(
        'New preset from current configuration',
        `
          <div class="cap-card-desc">${(globalThis.PlatformLanguage?.htmlText("settings","m_15fffb85f07437","Captures every feature, app, and setting value as a reusable set you can apply here or hand to new organizations at signup.") ?? "Captures every feature, app, and setting value as a reusable set you can apply here or hand to new organizations at signup.")}</div>
          <input class="cs-in" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_0d5150f680542b","Preset name") ?? "Preset name")}" data-cap-preset-name>
          <input class="cs-in" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_696f7079a6c3c9","Description (optional)") ?? "Description (optional)")}" data-cap-preset-desc>
        `,
        `
          <button class="cs-btn ghost" type="button" data-cap-modal-cancel>${(globalThis.PlatformLanguage?.htmlText("settings","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
          <button class="cs-btn primary" type="button" data-cap-modal-save><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_6a3f466b1ac429"," Save Preset") ?? " Save Preset")}</button>
        `
      );
      overlay.querySelector('[data-cap-preset-name]')?.focus();
      overlay.querySelector('[data-cap-modal-cancel]')?.addEventListener('click', closeCapModal);
      overlay.querySelector('[data-cap-modal-save]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        const name = String(overlay.querySelector('[data-cap-preset-name]')?.value || '').trim();
        const description = String(overlay.querySelector('[data-cap-preset-desc]')?.value || '').trim();
        if (!name) { showToast((globalThis.PlatformLanguage?.text("settings","m_a70f7baf0bf79c","Name required") ?? "Name required"), (globalThis.PlatformLanguage?.text("settings","m_d9e8403f386c5e","Give the preset a name first.") ?? "Give the preset a name first."), false); return; }
        try {
          button.disabled = true;
          await window.Portal.capabilities.presets.create({ name, description, from_current: true });
          await window.Portal.capabilities.load({ refresh: true });
          closeCapModal();
          showToast((globalThis.PlatformLanguage?.text("settings","m_071bea52af59d9","Preset saved") ?? "Preset saved"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_e574c3573d625b",`"${v0}" was created from the current configuration.`,{v0}) ?? `"${v0}" was created from the current configuration.`)(name), true);
          renderAppFlags();
        } catch (error) {
          button.disabled = false;
          showToast((globalThis.PlatformLanguage?.text("settings","m_6de264981a1376","Could not save preset") ?? "Could not save preset"), error?.message || 'Preset creation failed.', false);
        }
      });
    }
    function renderCapabilityPresets(body, capState){
      const presets = capState.presets || [];
      const presetCard = (preset) => {
        const diff = capPresetDiff(capState, preset);
        const changed = diff.enable.length + diff.disable.length + diff.change.length;
        const onCount = Object.values(preset.values || {}).filter((value) => value === true).length;
        const isSignup = capState.signup_preset_id === preset.id;
        return `
          <div class="cap-card" data-cap-preset="${String(escapeHtml(preset.id))}">
            <h4>${String(escapeHtml(preset.name))}
              ${String(preset.builtin ? `<span class="cap-badge kind">${(globalThis.PlatformLanguage?.htmlText("settings","m_2f10650fabf493","Built-in") ?? "Built-in")}</span>` : `<span class="cap-badge dirty">${(globalThis.PlatformLanguage?.htmlText("settings","m_6edcf7d7d41112","Custom") ?? "Custom")}</span>`)}
              ${String(isSignup ? `<span class="cap-badge on">${(globalThis.PlatformLanguage?.htmlText("settings","m_8982ea068adaf1","Signup default") ?? "Signup default")}</span>` : '')}
              ${String(changed === 0 ? `<span class="cap-badge on">${(globalThis.PlatformLanguage?.htmlText("settings","m_46e47f1706df0c","Active") ?? "Active")}</span>` : '')}
            </h4>
            ${String(preset.description ? `<div class="cap-card-desc">${escapeHtml(preset.description)}</div>` : '')}
            <div class="cap-card-desc">${((v6,v7) => globalThis.PlatformLanguage?.htmlText("settings","m_66582881d8b086",`${v6} features on · ${v7}`,{v6,v7}) ?? `${v6} features on · ${v7}`)(onCount,changed === 0 ? 'matches current configuration' : `${changed} ${changed === 1 ? 'change' : 'changes'} from current`)}</div>
            <div class="cap-card-actions">
              <button class="cs-btn primary" type="button" data-cap-preset-apply="${String(escapeHtml(preset.id))}" ${String(changed === 0 ? 'disabled' : '')}><i class="fas fa-wand-magic-sparkles"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_e3454aac557316"," Apply") ?? " Apply")}</button>
              <button class="cs-btn ghost" type="button" data-cap-preset-load="${String(escapeHtml(preset.id))}">${(globalThis.PlatformLanguage?.htmlText("settings","m_90c1cbad9013ee","Load into editor") ?? "Load into editor")}</button>
              ${String(!isSignup ? `<button class="cs-btn ghost" type="button" data-cap-preset-signup="${escapeHtml(preset.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_4b9ac6e109db0a","Use at signup") ?? "Use at signup")}</button>` : '')}
              ${String(!preset.builtin ? `
                <button class="cs-btn ghost" type="button" data-cap-preset-update="${escapeHtml(preset.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_deb10a9a4158b1","Update from current") ?? "Update from current")}</button>
                <button class="cs-btn ghost" type="button" data-cap-preset-delete="${escapeHtml(preset.id)}" style="color:#b42318">${(globalThis.PlatformLanguage?.htmlText("settings","m_4fc60207629a44","Delete") ?? "Delete")}</button>
              ` : '')}
            </div>
          </div>
        `;
      };
      body.innerHTML = `
        <div class="cap-sections">
          <div class="cap-toolbar">
            <button class="cs-btn primary" type="button" data-cap-preset-form-open><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_14ce6410516ce5"," New Preset from Current") ?? " New Preset from Current")}</button>
          </div>
          <div class="cap-cards">${String(presets.map(presetCard).join(''))}</div>
        </div>
      `;
      body.querySelector('[data-cap-preset-form-open]')?.addEventListener('click', () => openPresetCreateModal());
      body.querySelectorAll('[data-cap-preset-apply]').forEach((button) => button.addEventListener('click', () => {
        const preset = presets.find((entry) => entry.id === button.dataset.capPresetApply);
        if (preset) openPresetApplyModal(capState, preset);
      }));
      body.querySelectorAll('[data-cap-preset-load]').forEach((button) => button.addEventListener('click', () => {
        const preset = (capState.presets || []).find((entry) => entry.id === button.dataset.capPresetLoad);
        if (!preset) return;
        const target = capPresetTargetValues(capState, preset);
        capabilityUi.draft = {};
        Object.entries(target).forEach(([key, value]) => capSetDraft(capState, key, value));
        capabilityUi.view = 'features';
        showToast((globalThis.PlatformLanguage?.text("settings","m_da588d88602e4f","Preset loaded") ?? "Preset loaded"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_53b8fc72f43b20",`"${v0}" is loaded as unsaved changes. Review and save to apply.`,{v0}) ?? `"${v0}" is loaded as unsaved changes. Review and save to apply.`)(preset.name), true);
        renderAppFlags();
      }));
      body.querySelectorAll('[data-cap-preset-signup]').forEach((button) => button.addEventListener('click', async () => {
        try {
          await window.Portal.capabilities.presets.setSignup(button.dataset.capPresetSignup);
          await window.Portal.capabilities.load({ refresh: true });
          showToast((globalThis.PlatformLanguage?.text("settings","m_27201869a0e8b2","Signup default set") ?? "Signup default set"), (globalThis.PlatformLanguage?.text("settings","m_6888b41c11a0ac","New organizations will start from this preset.") ?? "New organizations will start from this preset."), true);
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_ceb1ce5fea822d","Could not set signup default") ?? "Could not set signup default"), error?.message || 'Request failed.', false);
        }
      }));
      body.querySelectorAll('[data-cap-preset-update]').forEach((button) => button.addEventListener('click', async () => {
        try {
          await window.Portal.capabilities.presets.update(button.dataset.capPresetUpdate, { values: capState.raw || {} });
          await window.Portal.capabilities.load({ refresh: true });
          showToast((globalThis.PlatformLanguage?.text("settings","m_7c66764b8a3ad1","Preset updated") ?? "Preset updated"), (globalThis.PlatformLanguage?.text("settings","m_24ba9d9f79e861","Preset now matches the current configuration.") ?? "Preset now matches the current configuration."), true);
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_370b6f2614ddd4","Could not update preset") ?? "Could not update preset"), error?.message || 'Request failed.', false);
        }
      }));
      body.querySelectorAll('[data-cap-preset-delete]').forEach((button) => button.addEventListener('click', async () => {
        const preset = (capState.presets || []).find((entry) => entry.id === button.dataset.capPresetDelete);
        if (!preset) return;
        if (!window.confirm(((v0) => globalThis.PlatformLanguage?.text("settings","m_70584fc31c27f1",`Delete the "${v0}" preset? Organizations already using its configuration keep their settings.`,{v0}) ?? `Delete the "${v0}" preset? Organizations already using its configuration keep their settings.`)(preset.name))) return;
        try {
          await window.Portal.capabilities.presets.remove(preset.id);
          await window.Portal.capabilities.load({ refresh: true });
          showToast((globalThis.PlatformLanguage?.text("settings","m_14c26395b52d72","Preset deleted") ?? "Preset deleted"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_9c1e7a42ffbe65",`"${v0}" was removed.`,{v0}) ?? `"${v0}" was removed.`)(preset.name), true);
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_e2b3c7e4c99a2d","Could not delete preset") ?? "Could not delete preset"), error?.message || 'Request failed.', false);
        }
      }));
    }
    function capUserPermissionGranted(permissions, key){
      const items = permissions && typeof permissions === 'object' ? permissions : {};
      if (items[key] === true) return true;
      return items[key] !== false && items['*'] === true;
    }
    function renderCapabilityPermissions(body, capState){
      const orgId = currentOrgId();
      if (!capabilityUi.access) {
        if (!capabilityUi.accessLoading) {
          capabilityUi.accessLoading = true;
          Promise.all([
            window.PlatformAPI.workforce.accessRoles(orgId),
            window.PlatformAPI.workforce.accessMe(orgId).catch(() => null)
          ]).then(([rolesResult, meResult]) => {
            capabilityUi.access = {
              roles: Array.isArray(rolesResult?.roles) ? rolesResult.roles : [],
              me: meResult?.access_profile || null
            };
          }).catch((error) => {
            capabilityUi.access = { roles: [], me: null, error: error?.message || 'Could not load permission sets.' };
          }).finally(() => {
            capabilityUi.accessLoading = false;
            if (capabilityUi.view === 'permissions') renderAppFlags();
          });
        }
        body.innerHTML = `<div class="cap-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_39badf982585b4","Loading permission sets…") ?? "Loading permission sets…")}</div>`;
        return;
      }
      const { roles, me, error } = capabilityUi.access;
      const permissionNodes = capPermissionNodes(capState);
      const myPermissions = me?.effective_permissions || window.Portal?.currentUser?.permissions || {};
      const myRoleIds = Array.isArray(me?.access_role_ids) ? me.access_role_ids : [];
      const activeRoles = roles.filter((role) => role.status !== 'archived');
      const roleName = (id) => activeRoles.find((role) => role.id === id)?.name || id;
      const permissionGroups = {};
      permissionNodes.forEach((node) => {
        const groupLabel = capTopAppLabel(capState, node);
        if (!permissionGroups[groupLabel]) permissionGroups[groupLabel] = [];
        permissionGroups[groupLabel].push(node);
      });
      const knownPermissionKeys = new Set(permissionNodes.map((node) => node.permission_key));
      const extraRoleKeys = new Set();
      activeRoles.forEach((role) => Object.keys(role.permissions || {}).forEach((key) => {
        if (!knownPermissionKeys.has(key) && key !== '*') extraRoleKeys.add(key);
      }));
      const permissionOptions = () => {
        const options = permissionNodes
          .map((node) => ({ key: node.permission_key, label: node.label, description: node.description, access: node.access }));
        extraRoleKeys.forEach((key) => options.push({ key, label: key, description: '', access: '' }));
        return options;
      };
      const permissionChecklist = (options, selected, attr) => `
        <div class="cap-perm-list">
          ${options.map((option) => `
            <label class="cap-perm-row">
              <input type="checkbox" data-${attr}="${escapeHtml(option.key)}" ${selected[option.key] === true ? 'checked' : ''}>
              <span>${escapeHtml(option.label)}</span>
              ${option.access ? `<span class="cap-badge ${escapeHtml(option.access)}">${escapeHtml(option.access)}</span>` : ''}
              ${option.description ? `<span class="cap-perm-desc">${escapeHtml(option.description)}</span>` : ''}
            </label>
          `).join('')}
        </div>
      `;
      const roleCard = (role) => {
        const isMine = myRoleIds.includes(role.id);
        const grantCount = Object.values(role.permissions || {}).filter((value) => value === true).length;
        return `
          <div class="cap-card" data-cap-role="${String(escapeHtml(role.id))}">
            <h4>${String(escapeHtml(role.name))}
              ${String(role.is_system ? `<span class="cap-badge kind">${(globalThis.PlatformLanguage?.htmlText("settings","m_9df9882cf648fb","System") ?? "System")}</span>` : `<span class="cap-badge dirty">${(globalThis.PlatformLanguage?.htmlText("settings","m_6edcf7d7d41112","Custom") ?? "Custom")}</span>`)}
              ${String(isMine ? `<span class="cap-badge on">${(globalThis.PlatformLanguage?.htmlText("settings","m_24bfd239048801","Your set") ?? "Your set")}</span>` : '')}
            </h4>
            ${String(role.description ? `<div class="cap-card-desc">${escapeHtml(role.description)}</div>` : '')}
            <div class="cap-card-desc">${String(role.permissions?.['*'] === true ? 'Full access' : `${grantCount} ${grantCount === 1 ? 'grant' : 'grants'}`)}</div>
            <div class="cap-card-actions">
              ${String(!isMine ? `<button class="cs-btn primary" type="button" data-cap-role-switch="${escapeHtml(role.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_446edd2609d8ee","Switch to this set") ?? "Switch to this set")}</button>` : '')}
              <button class="cs-btn ghost" type="button" data-cap-role-view="${String(escapeHtml(role.id))}">${String(role.is_system ? 'View' : 'Edit')}</button>
              <button class="cs-btn ghost" type="button" data-cap-role-duplicate="${String(escapeHtml(role.id))}">${(globalThis.PlatformLanguage?.htmlText("settings","m_24fc1d3519ef6a","Duplicate") ?? "Duplicate")}</button>
              ${String(!role.is_system ? `<button class="cs-btn ghost" type="button" data-cap-role-archive="${escapeHtml(role.id)}" style="color:#b42318">${(globalThis.PlatformLanguage?.htmlText("settings","m_5546a92389e386","Archive") ?? "Archive")}</button>` : '')}
            </div>
          </div>
        `;
      };
      /**
       * One modal serves create, edit, and read-only viewing of a permission
       * set, so long checklists never stretch the card grid.
       */
      const openRoleModal = (mode, role = null) => {
        const editable = mode !== 'view';
        const selected = { ...(role?.permissions || {}) };
        const draw = () => {
          const options = permissionOptions();
          const overlay = capModal(
            mode === 'create' ? 'Create a permission set' : mode === 'edit' ? `Edit "${role.name}"` : `"${role.name}" permissions`,
            `
              ${mode === 'create' ? `
                <div class="cap-card-desc">${(globalThis.PlatformLanguage?.htmlText("settings","m_fcda8b2158981c","Sets are reusable groups of permissions. Assign users to a set for mass management; per-user overrides always take precedence.") ?? "Sets are reusable groups of permissions. Assign users to a set for mass management; per-user overrides always take precedence.")}</div>
                <div class="cap-form-row" style="display:flex;gap:8px;flex-wrap:wrap">
                  <input class="cs-in" type="text" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_4ab899aa9e2850","Set name") ?? "Set name")}" data-cap-role-name style="flex:1;min-width:160px">
                </div>
              ` : ''}
              ${permissionChecklist(options, selected, 'cap-role-perm')}
            `,
            editable ? `
              <button class="cs-btn ghost" type="button" data-cap-modal-cancel>${(globalThis.PlatformLanguage?.htmlText("settings","m_cbef679b21abb4","Cancel") ?? "Cancel")}</button>
              <button class="cs-btn primary" type="button" data-cap-modal-save><i class="fas fa-save"></i> ${String(mode === 'create' ? 'Create Set' : 'Save Set')}</button>
            ` : `<button class="cs-btn ghost" type="button" data-cap-modal-cancel>${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}</button>`
          );
          overlay.querySelectorAll('[data-cap-role-perm]').forEach((input) => {
            if (!editable) input.disabled = true;
            input.addEventListener('change', () => {
              if (input.checked) selected[input.dataset.capRolePerm] = true;
              else delete selected[input.dataset.capRolePerm];
            });
          });
          overlay.querySelector('[data-cap-modal-cancel]')?.addEventListener('click', closeCapModal);
          overlay.querySelector('[data-cap-modal-save]')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            try {
              button.disabled = true;
              if (mode === 'create') {
                const name = String(overlay.querySelector('[data-cap-role-name]')?.value || '').trim();
                if (!name) { showToast((globalThis.PlatformLanguage?.text("settings","m_a70f7baf0bf79c","Name required") ?? "Name required"), (globalThis.PlatformLanguage?.text("settings","m_f93a983be6ab00","Give the permission set a name first.") ?? "Give the permission set a name first."), false); button.disabled = false; return; }
                await window.PlatformAPI.workforce.createAccessRole(orgId, { name, permissions: selected });
                showToast((globalThis.PlatformLanguage?.text("settings","m_8193b4aa8d04e8","Permission set created") ?? "Permission set created"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_dc5a4a352d5073",`"${v0}" is ready to assign.`,{v0}) ?? `"${v0}" is ready to assign.`)(name), true);
              } else {
                await window.PlatformAPI.workforce.updateAccessRole(orgId, role.id, { permissions: selected, expected_revision: role.revision });
                showToast((globalThis.PlatformLanguage?.text("settings","m_a2c4c75a4efe53","Permission set saved") ?? "Permission set saved"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_8a0e10ebf439a8",`"${v0}" was updated.`,{v0}) ?? `"${v0}" was updated.`)(role.name), true);
              }
              closeCapModal();
              capabilityUi.access = null;
              renderAppFlags();
            } catch (error) {
              button.disabled = false;
              showToast((globalThis.PlatformLanguage?.text("settings","m_c45cece78e8013","Could not save set") ?? "Could not save set"), error?.message || 'Request failed.', false);
            }
          });
          if (mode === 'create') overlay.querySelector('[data-cap-role-name]')?.focus();
        };
        draw();
      };
      const myPermissionGroupsHtml = Object.entries(permissionGroups).map(([groupLabel, nodes]) => `
        <div class="cap-card">
          <h4>${escapeHtml(groupLabel)}</h4>
          ${nodes.map((node) => {
            const orgAvailable = capState.effective_by_key?.[node.key] !== false;
            const granted = capUserPermissionGranted(myPermissions, node.permission_key);
            return `
              <div class="cap-perm-row">
                <span class="cap-badge ${!orgAvailable ? 'off' : granted ? 'on' : 'off'}">${!orgAvailable ? 'App off' : granted ? 'Yes' : 'No'}</span>
                <span>${escapeHtml(node.label)}</span>
                <span class="cap-badge ${escapeHtml(node.access || 'read')}">${escapeHtml(node.access || 'read')}</span>
              </div>
            `;
          }).join('')}
        </div>
      `).join('');
      body.innerHTML = `
        <div class="cap-sections">
          ${String(error ? `<div class="cs-note">${escapeHtml(error)}</div>` : '')}
          <div class="cap-section-title">${(globalThis.PlatformLanguage?.htmlText("settings","m_42eb81f5ccdead","Your Access") ?? "Your Access")}</div>
          <div class="cap-card" style="border-style:dashed">
            <div class="cap-card-desc">${(globalThis.PlatformLanguage?.htmlText("settings","m_214c1d1cb8dec6","Signed in as ") ?? "Signed in as ")}<b>${String(escapeHtml(window.Portal?.currentUser?.name || window.Portal?.currentUser?.email || 'you'))}</b>${String(myRoleIds.length ? ` · permission ${myRoleIds.length === 1 ? 'set' : 'sets'}: ${myRoleIds.map((id) => escapeHtml(roleName(id))).join(', ')}` : ' · no explicit permission set (legacy role defaults apply)')}</div>
            <div class="cap-card-desc">${(globalThis.PlatformLanguage?.htmlText("settings","m_1f5a6ae6ee6696","Switching sets below changes what you can see and do. Individual overrides set by an admin still win over the set.") ?? "Switching sets below changes what you can see and do. Individual overrides set by an admin still win over the set.")}</div>
          </div>
          <div class="cap-myperm-groups">${String(myPermissionGroupsHtml)}</div>
          <div class="cap-toolbar" style="margin-top:4px">
            <div class="cap-section-title" style="flex:1">${(globalThis.PlatformLanguage?.htmlText("settings","m_9864b866a47464","Permission Sets") ?? "Permission Sets")}</div>
            <button class="cs-btn primary" type="button" data-cap-role-form-open><i class="fas fa-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9f813ee3470349"," New Permission Set") ?? " New Permission Set")}</button>
          </div>
          ${String(activeRoles.length ? `<div class="cap-cards">${activeRoles.map(roleCard).join('')}</div>` : '')}
        </div>
      `;
      body.querySelector('[data-cap-role-form-open]')?.addEventListener('click', () => openRoleModal('create'));
      body.querySelectorAll('[data-cap-role-view]').forEach((button) => button.addEventListener('click', () => {
        const role = activeRoles.find((entry) => entry.id === button.dataset.capRoleView);
        if (role) openRoleModal(role.is_system ? 'view' : 'edit', role);
      }));
      body.querySelectorAll('[data-cap-role-switch]').forEach((button) => button.addEventListener('click', async () => {
        const role = activeRoles.find((entry) => entry.id === button.dataset.capRoleSwitch);
        if (!role) return;
        if (!window.confirm(((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_776b9a8c19b92b",`Switch your ${v0} permission set to "${v1}"? This changes what you can access immediately.`,{v0,v1}) ?? `Switch your ${v0} permission set to "${v1}"? This changes what you can access immediately.`)('current',role.name))) return;
        const userId = String(window.__APP?.userId || window.Portal?.currentUser?.id || '');
        const nextRoleIds = [role.id];
        try {
          await window.PlatformAPI.workforce.saveUserProfile(orgId, userId, { access_role_ids: nextRoleIds });
          capabilityUi.access = null;
          showToast((globalThis.PlatformLanguage?.text("settings","m_946d69b4f02c49","Permission set switched") ?? "Permission set switched"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_9216e6bdd3a8a3",`You are now on "${v0}". Reload to apply everywhere.`,{v0}) ?? `You are now on "${v0}". Reload to apply everywhere.`)(role.name), true);
          window.dispatchEvent(new CustomEvent('fm:perms:updated'));
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_fea9960629ef0d","Could not switch set") ?? "Could not switch set"), error?.message || 'Request failed.', false);
        }
      }));
      body.querySelectorAll('[data-cap-role-duplicate]').forEach((button) => button.addEventListener('click', async () => {
        const role = activeRoles.find((entry) => entry.id === button.dataset.capRoleDuplicate);
        if (!role) return;
        const name = window.prompt((globalThis.PlatformLanguage?.text("settings","m_1810b444e49a37","Name for the duplicated permission set:") ?? "Name for the duplicated permission set:"), `${role.name} Copy`);
        if (!name) return;
        try {
          await window.PlatformAPI.workforce.createAccessRole(orgId, {
            name,
            description: role.description || '',
            permissions: { ...(role.permissions || {}) }
          });
          capabilityUi.access = null;
          showToast((globalThis.PlatformLanguage?.text("settings","m_17cb5d6cfca591","Set duplicated") ?? "Set duplicated"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_40f1ab177bcf70",`"${v0}" was created.`,{v0}) ?? `"${v0}" was created.`)(name), true);
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_15b54c79ff72d7","Could not duplicate set") ?? "Could not duplicate set"), error?.message || 'Request failed.', false);
        }
      }));
      body.querySelectorAll('[data-cap-role-archive]').forEach((button) => button.addEventListener('click', async () => {
        const role = activeRoles.find((entry) => entry.id === button.dataset.capRoleArchive);
        if (!role) return;
        if (!window.confirm(((v0) => globalThis.PlatformLanguage?.text("settings","m_a8d1e4783952ec",`Archive the "${v0}" permission set? Users assigned to it fall back to their other sets.`,{v0}) ?? `Archive the "${v0}" permission set? Users assigned to it fall back to their other sets.`)(role.name))) return;
        try {
          await window.PlatformAPI.workforce.archiveAccessRole(orgId, role.id, role.revision);
          capabilityUi.access = null;
          showToast((globalThis.PlatformLanguage?.text("settings","m_1e6778130f9d61","Set archived") ?? "Set archived"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_5d3ebb5180bbcd",`"${v0}" was archived.`,{v0}) ?? `"${v0}" was archived.`)(role.name), true);
          renderAppFlags();
        } catch (error) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_8a338d69893d29","Could not archive set") ?? "Could not archive set"), error?.message || 'Request failed.', false);
        }
      }));
    }
    async function renderDomainsSettings(){
      if (!paneDomains) return;
      if (!window.FirstMateDomainsSettings?.mount || !window.DomainsAPI) {
        paneDomains.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_828a54557c4595","The domains workflow could not be loaded.") ?? "The domains workflow could not be loaded.")}</div>`;
        return;
      }
      const usersResult = await usersList().catch(() => ({ ok:false, users:[] }));
      const users = usersResult?.ok && Array.isArray(usersResult.users) ? usersResult.users : [];
      const superAdmins = users.filter((user) => !user?.deleted && !user?.disabled && normLevel(user) === 'super_admin');
      const administrator = superAdmins.find((user) => normEmail(user) === ME_EMAIL) || superAdmins[0] || {};
      const nameParts = String(administrator.name || administrator.display_name || '').trim().split(/\s+/).filter(Boolean);
      const firstName = String(administrator.first_name || administrator.firstName || nameParts.shift() || '').trim();
      const lastName = String(administrator.last_name || administrator.lastName || nameParts.join(' ') || '').trim();
      await window.FirstMateDomainsSettings.mount({
        pane:paneDomains,
        orgId:currentOrgId(),
        registrantDefaults:{
          first_name:firstName,
          last_name:lastName,
          org_name:String(state?.name || '').trim(),
          address:organizationBusinessAddressFromState(),
          phone:String(state?.company_phone || '').trim(),
          email:String(state?.company_email || administrator.email || '').trim(),
          country:'US'
        },
        route:{
          workflow:readSettingsRoute().workflow,
          workflow_step:readSettingsRoute().workflowStep
        },
        writeRoute:writeSettingsRoute,
        closeRoute:() => {
          if (window.Portal?.navigation?.applying) return;
          window.Portal?.navigation?.backOrClose?.(
            ['workflow','workflow_step'],
            { workflow:'', workflow_step:'' },
            { source:'domain-onboarding-close' }
          );
        }
      });
    }
    // Settings › API & agents: drawn by apps/settings/api-agents.js with the shared setup text (api-access/agent-setup.js), loaded when first opened.
    async function renderApiAccessSettings(){
      const host=panel.querySelector('#csPaneApiAccess');if(!host||host.dataset.apiAccessMounted)return;
      host.dataset.apiAccessMounted='1';
      const load=(src)=>new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=src;script.onload=resolve;script.onerror=reject;document.head.append(script);});
      try {
        if(!window.FirstMateConnections)await load('/libraries/apps/settings/connections.js?v=20261227-gp744b');
        host.connectionPanel=await window.FirstMateConnections.mountAgents(host,{orgId:currentOrgId()});
      }catch(error){host.innerHTML=`<div class="cs-note">${escapeHtml(error?.message||(globalThis.PlatformLanguage?.text("api-access","section_unavailable","API & agents could not be loaded.") ?? "API & agents could not be loaded."))}</div>`;delete host.dataset.apiAccessMounted;}
    }
    async function renderConnectionsSettings(){
      const host=panel.querySelector('#csPaneConnections');if(!host)return;
      if(host.dataset.connectionsMounted){
        try { await host.connectionPanel?.refreshOverview?.(); }
        catch (_) { const status=host.querySelector('[data-status]');if(status)status.textContent='Could not refresh connection status.'; }
        return;
      }
      host.dataset.connectionsMounted='1';host.textContent='Loading connections…';
      try {if(!window.FirstMateConnections)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/apps/settings/connections.js?v=20261227-gp744b';script.onload=resolve;script.onerror=reject;document.head.append(script);});
        host.connectionPanel=await window.FirstMateConnections.mount(host,{orgId:currentOrgId()});
      }catch(error){host.textContent=error.message||'Could not load connections.';delete host.dataset.connectionsMounted;}
    }
    function setSubTab(which, options = {}){
      if (!tabAllowed(which)) return;
      closeSettingsSearch();
      activeTab = which;
      viewState.activeTab = which;
      if (options.updateRoute !== false && !window.Portal?.navigation?.applying) writeSettingsRoute({ sub:which, settingsView:'', settingsEntity:'', scopeTemplateView:'', terminologyQuery:'', terminologySection:'', terminologyStatus:'', workflow:'', workflow_step:'' }, { history:options.history || 'push', source:'settings-tab' });
      railNow.folded = false; legacyPages = [];
      if (which !== 'notifications') paneNotifications?.__notificationAgent?.close();
      panel.querySelectorAll('[data-settings-pane]').forEach((pane) => pane.classList.toggle('active', pane.dataset.settingsPane === which));
      markActivePane();
      syncSettingsSubtabs();
      if (which === 'my_settings' && canMySettings) renderMySettings();
      if (which === 'notifications') renderNotificationSettings();
      if (which === 'app_download') window.FirstMeasureAppDownload?.mount($('#csPaneAppDownload',panel), {orgId:currentOrgId()});
      if (which === 'offline') mountOfflineSettings();
      if (which === 'money' && canPayments) renderMoneySettings();
      if (which === 'calls' && canCallWorkflows) renderCallsSettings();
      if (which === 'contacts' && canContacts) renderContactsSettings();
      if (which === 'connections' && canCompany) renderConnectionsSettings();
      if (which === 'equipment' && canEquipment) renderEquipmentSettings();
      if (which === 'comms' && canComms) renderCommsSettings();
      if (which === 'assistant' && canAssistant) renderAssistantSettings();
      if (which === 'api_access') void renderApiAccessSettings();
      if (which === 'channels' && canChannels) renderChannelsSettings();
      if (which === 'feed' && canFeed) void renderFeedSettings();
      if (which === 'payroll' && canPayroll) renderPayrollSettings();
      if (which === 'reports' && canReports) renderReports();
      if (which === 'documents' && canDocuments) renderDocumentSettings();
      if (which === 'configuration' && canConfiguration) renderConfiguration({ view:options.settingsView });
      if (which === 'scheduling' && canScheduling) renderSchedulingSettings();
      if (which === 'project_scopes' && canScopeTemplates) renderScopeTemplates();
      if (which === 'storage' && canStorage) renderStorage();
      if (which === 'sms' && canSmsSettings) renderSmsSettings();
      if (which === 'domains' && canDomains) renderDomainsSettings();
      if (which === 'app_flags' && canAppFlags) renderAppFlags();
      if (which === 'pricebook' && canPricebook) renderPricebook();
      if (which === 'materials' && canMaterials) renderMaterialsSettings();
      if (which === 'automations' && canCompany) void renderAutomationsApp();
      if (which === 'lead_import' && canLeadImport) renderLeadImport();
      if (which === 'billing' && canBilling) renderBilling();
      if (which === 'billing') showBillingView(readSettingsRoute().settingsView === 'storage' ? 'storage' : (options.settingsView === 'storage' ? 'storage' : 'overview'));
      if (which === 'billing') renderPlatformBilling();
      scheduleSettingsSubtabsSync();
    }
    // The Offline page is this device's settings, drawn and kept current by the offline UI (platform-offline/offline-ui.js).
    let stopOfflineSettings = null;
    function mountOfflineSettings(){
      stopOfflineSettings?.();
      stopOfflineSettings = window.PlatformOfflineUI?.mountSettings?.($('#csPaneOffline',panel)) || null;
    }

    /** GP-680: the agentic flow player when the assistant is on here and the flow `notifications` plays; null otherwise. */
    const NOTIFICATION_FLOW='notifications';
    async function notificationAgentPlayer(orgId){
      try {
        // The assistant's capability, as the top bar reads it (topbar.js assistantAllowed): the agentic conversation needs it.
        if(window.Portal?.can&&window.Portal?.capabilities?.can&&window.Portal.can('apps.assistant')===false)return null;
      } catch (_) {}
      try {
        // The assistant's file waits until something needs it (docs/architecture/lazy-apps.md).
        if(!window.PlatformAssistant?.workspace)await window.FirstMateEmbeddableApps?.need?.('PlatformAssistant');
        if(!window.PlatformAssistant?.workspace)return null;
        if(!window.FirstMateAgenticFlow?.open)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/flows/agentic.js';script.onload=resolve;script.onerror=reject;document.head.appendChild(script);});
        if(!window.FirstMateAgenticFlow?.open)return null;
        const base=(String(window.PlatformAPI?.baseUrl?.()||'').trim()||`${location.origin}/v1/platform`).replace(/\/platform\/?$/,'/flows');
        const url=`${base}/organizations/${encodeURIComponent(orgId)}/flows/${NOTIFICATION_FLOW}`;
        const answer=window.PlatformAPI?.request?await window.PlatformAPI.request(url):await fetch(url,{credentials:'include'}).then(response=>response.ok?response.json():null);
        return answer?.flow?.definition?.kind==='agentic'&&answer.flow.definition.agent?.subject==='person'?window.FirstMateAgenticFlow:null;
      } catch (_) { return null; }
    }
    async function renderNotificationSettings(){
      if (!paneNotifications) return;
      paneNotifications.__notificationResize?.disconnect();
      paneNotifications.__notificationAgent?.close();
      paneNotifications.innerHTML=`<div class="my-settings-status" role="status">${(globalThis.PlatformLanguage?.htmlText("settings","m_09f5582d192f36","Loading notification preferences…") ?? "Loading notification preferences…")}</div>`;
      const notificationOrgId=currentOrgId(),notificationBranchId=currentBranchId();
      try {
        await window.PlatformAPI.notifications.initialize?.(notificationOrgId);
        const result=await window.PlatformAPI.notifications.preferences(notificationOrgId,notificationBranchId);
        // Settings describe reusable notifications; template values belong to each delivery.
        const notificationLabel=value=>String(value||'').replace(/\{\{\s*([^{}]+?)\s*\}\}/g,(_,field)=>{
          const name=field.trim().split('.').pop().replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ');
          return name.replace(/\bname$/i,'').trim()||'item';
        }).replace(/\s+/g,' ').trim().replace(/^./,letter=>letter.toUpperCase());
        const buildGroups=result=>{
          const grouped=new Map(),customKeys=new Set(result.custom_keys||[]);
          for(const group of result.catalog||[])for(const original of group.definitions||[]){
            if(original.personal_removed)continue;
            const d={...original,label:notificationLabel(original.label),description:notificationLabel(original.description)};
            if(group.kind==='app'&&d.event&&!customKeys.has(d.key)&&!['in_app','push','email','sms','celebration','toast','audio'].some(method=>result.preferences?.[method]?.[d.key]===true))continue;
            const custom=group.kind==='custom'||d.key.startsWith('event.');
            const kind=custom?'custom':group.id.startsWith('scope.')||group.kind==='workflow'||['flows','scopes'].includes(d.tab)?'workflows':d.tab||(['messages','mentions'].includes(d.key)?'messaging':'general');
            const id=kind+':'+(custom?(d.group_id||'miscellaneous'):group.id),label=custom?(d.group_label||'Miscellaneous'):group.label;
            if(group.id==='custom-automations')d.legacy_custom=true;
            if(!grouped.has(id))grouped.set(id,{id,label,kind,disabled:group.disabled,definitions:[]});
            grouped.get(id).definitions.push(d);
          }
          return [...grouped.values()];
        };
        let groups=buildGroups(result);
        const preferences=result.preferences||{in_app:{},push:{}};
        const surfaces=['in_app','push','email','sms','celebration','toast','audio','in_app_sound','in_app_badge','in_app_bell'];
        for(const surface of surfaces)preferences[surface]??={};
        const collapsed=new Set(),advanced=new Set(),pending=Object.fromEntries(surfaces.map(surface=>[surface,{}]));
        let section='all',query='',saving=false,columns=1,sort='default',registration;
        paneNotifications.innerHTML=`<style>
          #csPaneNotifications{height:100%;min-height:0}
          #csPaneNotifications .nc-shell{container-type:inline-size;display:flex;flex-direction:column;height:100%;min-height:0;gap:12px;color:#182230}
          #csPaneNotifications .nc-body{display:grid;grid-template-columns:minmax(0,1fr) clamp(350px,32%,420px);gap:12px;flex:1;min-height:0}
          #csPaneNotifications .nc-results{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-right:6px}
          #csPaneNotifications .nc-section-title{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#667085;margin:8px 0 0}
          #csPaneNotifications .nc-assistant{min-height:0;display:flex;flex-direction:column;border:1px solid #e4e7ec;border-radius:12px;background:#fff;overflow:hidden}
          #csPaneNotifications .nc-assistant header{padding:12px 14px;border-bottom:1px solid #e4e7ec;display:flex;gap:10px;align-items:center;font-size:14px}
          #csPaneNotifications .nc-assistant header strong{flex:1;min-width:0}
          #csPaneNotifications .nc-logo{display:inline-block;flex-shrink:0;width:24px;height:24px;background:var(--primary-readable,var(--primary,#175cd3));-webkit-mask:url('/images/logo_square.png') center/contain no-repeat;mask:url('/images/logo_square.png') center/contain no-repeat}
          #csPaneNotifications .nc-assistant header button{width:32px;height:32px;border:1px solid #e4e7ec;border-radius:9px;background:#fff;color:#667085;font:inherit;cursor:pointer}
          #csPaneNotifications .nc-conversation{flex:1;min-height:0;overflow:auto;padding:14px;overscroll-behavior:contain;display:flex;flex-direction:column;gap:10px}
          #csPaneNotifications .nc-conversation>*{flex:0 0 auto}
          #csPaneNotifications .nc-msg{max-width:92%;padding:9px 12px;margin:0;border-radius:12px;overflow-wrap:anywhere;font-size:13.5px;line-height:1.45}
          #csPaneNotifications .nc-msg.user{align-self:flex-end;background:var(--primary-readable,var(--primary,#175cd3));color:#fff;border-bottom-right-radius:4px;white-space:pre-wrap}
          #csPaneNotifications .nc-msg.assistant{align-self:flex-start;background:#f2f4f7;color:#101828;border:0;border-bottom-left-radius:4px}
          #csPaneNotifications .nc-welcome{text-align:center;color:#667085;padding:44px 18px 10px;font-size:12.5px;line-height:1.5}
          #csPaneNotifications .nc-welcome .nc-logo{width:34px;height:34px;margin-bottom:10px}
          #csPaneNotifications .nc-welcome strong{display:block;color:#101828;font-size:14px;margin-bottom:4px}
          #csPaneNotifications .nc-compose{flex:0 0 auto;padding:11px 13px;border-top:1px solid #e4e7ec;display:flex;flex-direction:column;gap:7px}
          #csPaneNotifications .nc-compose-shell{display:flex;align-items:flex-end;gap:5px;min-height:54px;padding:5px 7px 5px 12px;border:1px solid #e4e7ec;border-radius:28px;background:#fff;box-shadow:0 3px 14px #10182812}
          #csPaneNotifications .nc-compose-shell:focus-within{border-color:var(--primary-readable,var(--primary,#175cd3))}
          #csPaneNotifications .nc-compose textarea{flex:1;min-width:0;box-sizing:border-box;resize:none;border:0;background:transparent;padding:9px 5px;font:inherit;font-size:13px;line-height:22px;height:40px;min-height:40px;max-height:170px;outline:none}
          #csPaneNotifications .nc-send{flex:0 0 auto;align-self:flex-end;width:40px;height:40px;border-radius:50%;border:0;cursor:pointer;background:var(--primary-readable,var(--primary,#175cd3));color:#fff;display:inline-flex;align-items:center;justify-content:center}
          #csPaneNotifications .nc-send:disabled{opacity:.5;cursor:default}
          #csPaneNotifications .nc-chat-status{font-size:11px;color:#667085;overflow-wrap:anywhere}
          #csPaneNotifications .nc-chat-status:empty{display:none}
          #csPaneNotifications .nc-toolbar select,#csPaneNotifications [data-nc-add]{height:38px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:8px;padding:0 12px;font:inherit;font-size:12px;background:#fff;color:#344054;white-space:nowrap;cursor:pointer}
          #csPaneNotifications .nc-toolbar{flex-shrink:0}
          @container(max-width:740px){#csPaneNotifications .nc-body{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(200px,1fr) minmax(240px,.7fr);overflow:auto}#csPaneNotifications .nc-assistant{display:flex}}
          #csPaneNotifications .nc-agentic{flex:1;min-height:0;display:flex}
          #csPaneNotifications .nc-agentic>.fmaf{flex:1;min-width:0;height:auto}
          #csPaneNotifications .nc-agentic .fmaf-cardhead{display:none}
          #csPaneNotifications .nc-widget{display:flex;flex-direction:column;gap:12px;height:100%;min-height:0;box-sizing:border-box}
          #csPaneNotifications .nc-shell.is-agentic .nc-body{grid-template-columns:minmax(0,1fr)}

          #csPaneNotifications .nc-body[hidden],#csPaneNotifications .nc-settings[hidden],#csPaneNotifications .nc-search[hidden]{display:none}
          #csPaneNotifications [data-nc-settings]{margin-left:auto;white-space:nowrap;height:38px;border-radius:9px}
          #csPaneNotifications [data-nc-settings][aria-pressed=true]{background:var(--primary-readable,#18794e);color:white;border-color:transparent}
          #csPaneNotifications .nc-settings{overflow:auto;min-height:0;display:grid;gap:16px;align-content:start;padding-bottom:20px;max-width:100%}
          #csPaneNotifications .nc-settings-header h2{font-size:20px;margin:0 0 6px}#csPaneNotifications .nc-settings p{color:#667085;font-size:12px;line-height:1.6;margin:6px 0 14px}
          #csPaneNotifications .nc-settings-card{background:white;border:1px solid #e4e7ec;border-radius:14px;padding:20px;max-width:900px;box-sizing:border-box;width:100%}
          #csPaneNotifications .nc-settings-card h3{font-size:14px;margin:0 0 5px}#csPaneNotifications .nc-settings-card h4{font-size:12px;margin:20px 0 8px;color:#344054}
          #csPaneNotifications .nc-setting-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:40px;font-size:12px;color:#344054}
          #csPaneNotifications .nc-setting-toggle>span:first-child{min-width:0;overflow-wrap:anywhere}#csPaneNotifications .nc-setting-toggle small{display:block;font-size:11px;color:#667085;margin-top:4px}
          #csPaneNotifications .nc-method-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:4px 30px}
          #csPaneNotifications .nc-quiet-times{display:grid;grid-template-columns:1fr 1fr 2fr;gap:14px;margin-top:14px}
          #csPaneNotifications .nc-quiet-times label{display:grid;gap:7px;font-size:12px;color:#475467;min-width:0}
          #csPaneNotifications .nc-quiet-times input{min-width:0;width:100%;box-sizing:border-box;height:38px;border:1px solid #d0d5dd;border-radius:8px;padding:8px 10px;font:inherit;color:#344054;background:white}
          #csPaneNotifications .nc-settings-actions{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:20px;font-size:12px;color:#667085}
          #csPaneNotifications .nc-rule-toggle{padding:12px 0;border-bottom:1px solid #f2f4f7}#csPaneNotifications .nc-history-entry{padding:10px 0;border-bottom:1px solid #f2f4f7;overflow-wrap:anywhere}
          @container(max-width:500px){#csPaneNotifications .nc-settings-card{padding:15px}#csPaneNotifications .nc-quiet-times{grid-template-columns:1fr 1fr}#csPaneNotifications .nc-quiet-times label:last-child{grid-column:1/-1}}
          #csPaneNotifications .nc-toolbar :is([data-nc-add],[data-nc-settings],[data-nc-sort],.nc-search input){height:34px;min-height:34px;max-height:34px;box-sizing:border-box;line-height:1;padding-top:0;padding-bottom:0}
          #csPaneNotifications [data-nc-add]{align-self:center;padding:0 10px!important;font-size:12px!important;min-height:34px!important;height:34px!important;box-sizing:border-box!important}
          #csPaneNotifications .nc-settings-title{display:flex;align-items:center;justify-content:space-between;gap:12px}
          #csPaneNotifications .nc-settings-title h3{margin:0}
          #csPaneNotifications .nc-settings-card{padding:16px}
          #csPaneNotifications .nc-method-grid{grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0 12px;max-width:720px}
          #csPaneNotifications .nc-setting-toggle{min-height:30px;gap:8px;justify-content:flex-start}
          #csPaneNotifications .nc-method-grid .nc-switch{order:-1;min-height:30px}
          #csPaneNotifications .nc-quiet-times{gap:10px;margin-top:10px}
          #csPaneNotifications .nc-quiet-times select{height:34px;min-width:0;width:100%;font:inherit;color:inherit;border:1px solid #d0d5dd;border-radius:8px;background:white;padding:0 8px}
          #csPaneNotifications .nc-quiet-times input{height:34px}
          #csPaneNotifications .nc-settings-actions{margin-top:8px;min-height:16px}
          #csPaneNotifications .nc-help{display:inline-grid;place-items:center;padding:0;width:16px;height:16px;border:1px solid #98a2b3;border-radius:50%;background:none;color:#667085;font:italic 11px Georgia;cursor:help;vertical-align:middle}
          #csPaneNotifications .nc-rule-summary{grid-column:1/-1;margin:0;padding:0 0 7px;color:#667085;font-size:11px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          #csPaneNotifications .nc-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
          #csPaneNotifications [data-nc-add]{display:inline-flex;align-items:center;justify-content:center;gap:7px;background:var(--primary-readable,#18794e);border-color:transparent;color:white;font-weight:600;box-shadow:0 1px 2px #10182818}
          #csPaneNotifications [data-nc-add] span{font-size:20px;font-weight:400;line-height:1}
          #csPaneNotifications [data-nc-add]:hover{filter:brightness(.94)}
          #csPaneNotifications [data-nc-settings]{display:grid;place-items:center;flex:0 0 36px;width:36px;height:36px;padding:0;border:1px solid #d0d5dd;border-radius:9px;background:white;color:#475467;cursor:pointer}
          #csPaneNotifications [data-nc-settings][aria-pressed=true]{color:var(--primary-readable,#18794e);background:#f2f4f7}
          #csPaneNotifications .nc-toolbar select{max-width:130px;padding:0 6px}
          #csPaneNotifications .nc-tabs{max-width:100%;overflow-x:auto;flex-shrink:1;display:flex;gap:4px;padding:3px;border-radius:9px;background:#f2f4f7}
          #csPaneNotifications .nc-tabs button{border:0;background:transparent;color:#667085;border-radius:6px;padding:8px 8px;font:600 12px inherit;cursor:pointer}
          #csPaneNotifications .nc-tabs button[aria-pressed=true]{background:#fff;color:var(--primary-readable,#18794e);box-shadow:0 1px 3px #10182815}
          #csPaneNotifications .nc-search{flex:1;min-width:130px;position:relative}
          #csPaneNotifications .nc-search i{position:absolute;left:12px;top:12px;color:#98a2b3;font-size:12px}
          #csPaneNotifications .nc-search input{width:100%;height:38px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;padding:8px 12px 8px 34px;font:inherit;font-size:12px;box-sizing:border-box}
          #csPaneNotifications .nc-list{display:grid;gap:12px;align-content:start}
          #csPaneNotifications .nc-card{border:1px solid #e4e7ec;border-radius:12px;background:#fff}
          #csPaneNotifications .nc-heading{width:100%;display:flex;align-items:center;gap:9px;padding:13px 16px;border:0;border-radius:12px;background:#f8fafb;color:#182230;text-align:left;font:inherit;cursor:pointer}
          #csPaneNotifications .nc-heading strong{font-size:13px;font-weight:650;flex:1}
          #csPaneNotifications .nc-heading small{font-size:11px;color:#667085}
          #csPaneNotifications .nc-heading i{font-size:10px;color:#667085;transition:transform .15s}
          #csPaneNotifications .nc-heading[aria-expanded=false] i{transform:rotate(-90deg)}
          #csPaneNotifications .nc-grid{display:grid;grid-template-columns:repeat(var(--nc-columns,1),minmax(0,1fr));padding:0 0 8px}
          #csPaneNotifications .nc-col{min-width:0;padding:0 12px}
          #csPaneNotifications .nc-col+.nc-col{border-left:1px solid #d0d5dd}
          #csPaneNotifications .nc-colhead,#csPaneNotifications .nc-row{display:grid;grid-template-columns:minmax(0,1fr) 76px 36px 24px;align-items:center;gap:4px}
          #csPaneNotifications .nc-colhead{height:30px;color:#667085;font-size:10px;border-bottom:1px solid #eaecf0}
          #csPaneNotifications .nc-colhead span:not(:first-child){text-align:center}
          #csPaneNotifications .nc-row{min-height:44px;border-bottom:1px solid #f2f4f7}
          #csPaneNotifications .nc-mode{display:flex;align-items:center;gap:1px;padding:1px;height:18px;box-sizing:border-box;border-radius:10px;background:#edf0f3}
          #csPaneNotifications .nc-mode button{flex:1;min-width:0;border:0;border-radius:9px;background:transparent;color:#667085;padding:0 3px;height:16px;display:flex;align-items:center;justify-content:center;line-height:1;font-family:inherit;font-size:11px;cursor:pointer}
          #csPaneNotifications .nc-mode button[aria-pressed=true]{background:#fff;color:var(--primary-readable,#18794e);box-shadow:0 1px 3px #10182820}
          #csPaneNotifications .nc-mode button:focus-visible,#csPaneNotifications .nc-expand:focus-visible{outline:2px solid var(--primary-readable,#18794e);outline-offset:2px}
          #csPaneNotifications .nc-info .nc-expand{display:grid;place-items:center;width:24px;height:32px;padding:0;cursor:pointer;color:#667085;border-radius:6px}
          #csPaneNotifications .nc-expand svg{transition:transform .15s}
          #csPaneNotifications .nc-expand[aria-expanded=true] svg{transform:rotate(180deg)}
          #csPaneNotifications .nc-advanced{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-start;gap:12px;padding:2px 4px 6px;font-size:11px;color:#667085}
          #csPaneNotifications .nc-option{display:flex;align-items:center;gap:5px}
          #csPaneNotifications .nc-option .nc-switch{min-height:28px;min-width:32px}
          #csPaneNotifications .nc-switch input:disabled{cursor:default}
          #csPaneNotifications .nc-switch input:disabled+.nc-track{opacity:.4}
          #csPaneNotifications .nc-row:last-child{border-bottom:0}
          #csPaneNotifications .nc-label{display:flex;gap:6px;padding-right:8px;align-items:center;min-width:0;font-size:12px;line-height:1.4}
          #csPaneNotifications .nc-label>span:first-child{min-width:0;overflow-wrap:anywhere}
          #csPaneNotifications .nc-info{position:relative;display:inline-flex;flex-shrink:0}
          #csPaneNotifications .nc-info button{border:0;background:none;color:#98a2b3;padding:10px 5px;cursor:help;font-size:12px}
          #csPaneNotifications .nc-info button i{display:inline-grid;place-items:center;width:13px;height:13px;border:1px solid currentColor;border-radius:50%;font:italic 10px Georgia,serif}
          #csPaneNotifications .nc-info button i:before{content:'i';font:italic 10px Georgia,serif}
          #csPaneNotifications .nc-tip{position:fixed;z-index:1000;display:none;width:max-content;max-width:min(240px,calc(100vw - 24px));padding:6px 8px;border:1px solid #e4e7ec;border-radius:8px;background:#182230;color:#fff;font-size:12px;line-height:1.5;box-shadow:0 4px 12px #10182820}
          #csPaneNotifications .nc-tip{pointer-events:none}
          #csPaneNotifications .nc-tip:after{content:'';position:absolute;left:var(--arrow-left,50%);bottom:-5px;width:8px;height:8px;background:#182230;transform:translateX(-50%) rotate(45deg)}
          #csPaneNotifications .nc-tip[data-below=true]:after{bottom:auto;top:-5px}
          #csPaneNotifications .nc-info:hover .nc-tip,#csPaneNotifications .nc-info:focus-within .nc-tip{display:block}
          #csPaneNotifications .nc-switch{display:flex;justify-content:center;align-items:center;position:relative;min-height:40px;min-width:32px;margin:0;cursor:pointer}
          #csPaneNotifications .nc-switch input{position:absolute;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:pointer;z-index:1}
          #csPaneNotifications .nc-track{width:30px;height:18px;border-radius:12px;background:#d0d5dd;position:relative;transition:background .15s}
          #csPaneNotifications .nc-track:after{content:'';position:absolute;top:3px;left:3px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px #10182820;transition:transform .15s}
          #csPaneNotifications input:checked+.nc-track{background:var(--primary-readable,#18794e)}
          #csPaneNotifications input:checked+.nc-track:after{transform:translateX(12px)}
          #csPaneNotifications input:focus-visible+.nc-track{outline:2px solid var(--primary-readable,#18794e);outline-offset:3px}
          #csPaneNotifications .nc-empty{font-size:12px;line-height:1.6;color:#667085;padding:14px 16px}
          #csPaneNotifications .nc-status{font-size:12px;min-height:18px;color:#667085}
          #csPaneNotifications .nc-status[data-error=true]{color:#b42318}
          #csPaneNotifications [hidden]{display:none!important}
          @media(prefers-reduced-motion:reduce){#csPaneNotifications .nc-track,#csPaneNotifications .nc-track:after{transition:none}}
        </style><div class="nc-shell" data-settings-autosave="off">
          <div class="nc-toolbar"><div class="nc-tabs" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_17663ddda6cb68","Notification groups") ?? "Notification groups")}">${[['all','All'],['general','General'],['messaging','Messaging'],['workflows','Workflows'],['documents','Documents'],['custom','Custom']].map(([key,label])=>`<button type="button" data-nc-tab="${key}" aria-pressed="${key==='all'}">${label}</button>`).join('')}</div><label class="nc-search"><i class="fas fa-search" aria-hidden="true"></i><input type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_6cf855fe25eb63","Search notifications…") ?? "Search notifications…")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_9a4e62cc36b0a5","Search notifications and categories") ?? "Search notifications and categories")}"></label><select data-nc-sort aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_b61a549dc0bd64","Sort notifications") ?? "Sort notifications")}"><option value="default">${(globalThis.PlatformLanguage?.htmlText("settings","m_234080acc28117","Default order") ?? "Default order")}</option><option value="name">${(globalThis.PlatformLanguage?.htmlText("settings","m_bc2e8c60e0a22b","Name A–Z") ?? "Name A–Z")}</option><option value="enabled">${(globalThis.PlatformLanguage?.htmlText("settings","m_3c1fce6ec7289b","Enabled first") ?? "Enabled first")}</option></select><button type="button" class="cs-btn" data-nc-add><span aria-hidden="true">+</span> Add notification</button><button type="button" class="cs-btn" data-nc-settings aria-label="Notification settings" title="Notification settings" aria-pressed="false" aria-controls="nc-settings-panel"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.43 12.98c.04-.32.07-.65.07-.98s-.03-.66-.08-.98l2.11-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1a7.3 7.3 0 0 0-1.69-.98L14.48 2.4a.49.49 0 0 0-.49-.4h-4c-.25 0-.45.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1a.49.49 0 0 0-.61.22l-2 3.46a.49.49 0 0 0 .12.64l2.11 1.65c-.04.32-.07.66-.07.98s.03.66.08.98l-2.11 1.65a.5.5 0 0 0-.12.64l2 3.46c.12.22.38.3.61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.04.24.24.42.49.42h4c.25 0 .45-.18.49-.42l.38-2.65a7.3 7.3 0 0 0 1.69-.98l2.49 1c.23.09.49 0 .61-.22l2-3.46a.49.49 0 0 0-.12-.64l-2.11-1.65ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"/></svg></button></div>
          <div class="nc-body"><div class="nc-results"><div class="nc-list"></div></div><aside class="nc-assistant" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_5b25a812504adc","Notification assistant") ?? "Notification assistant")}"><header><span class="nc-logo" aria-hidden="true"></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_675cdc60e59266","FirstMate assistant") ?? "FirstMate assistant")}</strong><button type="button" data-nc-new title="${(globalThis.PlatformLanguage?.htmlText("settings","m_84e4d3109d655d","New conversation") ?? "New conversation")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_84e4d3109d655d","New conversation") ?? "New conversation")}">+</button></header><div class="nc-conversation" role="log" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_92897a3e307a52","Notification conversation") ?? "Notification conversation")}" aria-live="polite"></div><form class="nc-compose"><div class="nc-compose-shell"><textarea id="nc-prompt" rows="1" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_40ecd11f3f31cb","Describe your custom notification") ?? "Describe your custom notification")}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_79e509d3cc58f8","Describe your notification…") ?? "Describe your notification…")}" required maxlength="4000"></textarea><button type="submit" class="nc-send" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_c23a056552a09f","Send") ?? "Send")}" title="${(globalThis.PlatformLanguage?.htmlText("settings","m_c23a056552a09f","Send") ?? "Send")}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg></button></div><div class="nc-chat-status" role="status"></div></form></aside></div>
          <div class="nc-status" role="status" aria-live="polite"></div><button type="button" class="cs-btn" data-nc-retry hidden>${(globalThis.PlatformLanguage?.htmlText("settings","m_5ede774dc3f22a","Retry saving") ?? "Retry saving")}</button>
          ${window.PlatformPush?.available?.()?`<div class="li-actions"><button class="cs-btn" type="button" data-nc-enable>${(globalThis.PlatformLanguage?.htmlText("settings","m_c7fc7c3f3d684d","Enable push on this phone") ?? "Enable push on this phone")}</button><button class="cs-btn" type="button" data-nc-disable>${(globalThis.PlatformLanguage?.htmlText("settings","m_d93434462ad831","Disable on this phone") ?? "Disable on this phone")}</button></div>`:''}
        </div>`;
        const shell=paneNotifications.querySelector('.nc-shell'),list=shell.querySelector('.nc-list'),status=shell.querySelector('.nc-status'),retry=shell.querySelector('[data-nc-retry]');
        const deliveryPanel=document.createElement('section');
        deliveryPanel.id='nc-settings-panel';deliveryPanel.className='nc-settings';deliveryPanel.hidden=true;
        const toggle=(label,name,value='')=>`<label class="nc-setting-toggle"><span>${label}</span><span class="nc-switch"><input type="checkbox" role="switch" name="${name}" ${value?`value="${value}"`:''}><span class="nc-track" aria-hidden="true"></span></span></label>`;
        const info=(label,description)=>`<button type="button" class="nc-help" aria-label="${escapeHtml(label)}" title="${escapeHtml(description)}" data-fm-tooltip="${escapeHtml(description)}">i</button>`;
        deliveryPanel.innerHTML=`<header class="nc-settings-header"><h2>Notification settings</h2></header><section class="nc-settings-card"><form data-quiet-form><div class="nc-settings-title"><h3>Quiet Hours</h3>${toggle('Use Quiet Hours','enabled')}</div><div class="nc-quiet-times"><label>From<input name="start" type="time" required></label><label>Until<input name="end" type="time" required></label><label>Time zone<select name="timezone" required></select></label></div><h4>Pause these delivery methods</h4><div class="nc-method-grid">${[['push','Push notifications'],['sms','Text messages'],['email','Email'],['audio','Audio'],['toast','Toasts'],['celebration','Celebrations'],['in_app','In-app notifications']].map(([key,label])=>toggle(label,'method',key)).join('')}</div><div class="nc-settings-actions"><span data-quiet-status role="status" aria-live="polite"></span><button type="button" class="cs-btn" data-quiet-retry hidden>Retry</button></div></form></section><section class="nc-settings-card" data-rule-history></section><div data-notification-org-settings></div>`;
        shell.querySelector('.nc-body').after(deliveryPanel);
        const showNotificationSettings=visible=>{
          deliveryPanel.hidden=!visible;shell.querySelector('.nc-body').hidden=visible;
          shell.querySelector('[data-nc-settings]').setAttribute('aria-pressed',String(visible));
          shell.querySelectorAll('[data-nc-tab]').forEach(button=>button.setAttribute('aria-pressed',String(!visible&&button.dataset.ncTab===section)));
          shell.querySelector('[data-nc-add]').hidden=visible;shell.querySelector('.nc-search').hidden=visible;shell.querySelector('[data-nc-sort]').hidden=visible;
        };
        shell.querySelector('[data-nc-settings]').addEventListener('click',()=>showNotificationSettings(deliveryPanel.hidden));
        let personalEditable=result.permissions?.personal!==false;
        const quietForm=deliveryPanel.querySelector('form'),quiet=result.quiet_hours||{enabled:false,start:'22:00',end:'08:00',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,methods:['push','sms','audio']};
        const zones=[...new Set([quiet.timezone,Intl.DateTimeFormat().resolvedOptions().timeZone,'UTC',...(Intl.supportedValuesOf?.('timeZone')||['America/Los_Angeles','America/Denver','America/Chicago','America/New_York','Europe/London','Europe/Paris','Asia/Tokyo','Australia/Sydney'])])].sort();
        quietForm.elements.timezone.innerHTML=zones.map(zone=>`<option value="${escapeHtml(zone)}">${escapeHtml(zone.replaceAll('_',' ').replaceAll('/',' / '))}</option>`).join('');
        quietForm.elements.enabled.checked=!!quiet.enabled;for(const key of ['start','end','timezone'])quietForm.elements[key].value=quiet[key];
        quietForm.querySelectorAll('[name=method]').forEach(el=>el.checked=quiet.methods.includes(el.value));
        const applyQuietPermission=()=>{quietForm.querySelectorAll('input,select,button').forEach(el=>el.disabled=!personalEditable);if(!personalEditable)quietForm.querySelector('[data-quiet-status]').textContent='Your organization manages these settings.';};applyQuietPermission();
        let quietQueue=Promise.resolve(),quietTimer,quietVersion=0;
        const saveQuiet=()=>{
          clearTimeout(quietTimer);if(!personalEditable||!quietForm.reportValidity())return;
          const version=++quietVersion,payload={enabled:quietForm.elements.enabled.checked,start:quietForm.elements.start.value,end:quietForm.elements.end.value,timezone:quietForm.elements.timezone.value,methods:[...quietForm.querySelectorAll('[name=method]:checked')].map(el=>el.value)},status=quietForm.querySelector('[data-quiet-status]'),retry=quietForm.querySelector('[data-quiet-retry]');
          status.textContent='Saving…';retry.hidden=true;
          quietQueue=quietQueue.catch(()=>{}).then(async()=>{try{await window.PlatformAPI.notifications.saveQuietHours(notificationOrgId,payload);result.quiet_hours=payload;if(version===quietVersion)status.textContent='Saved';}catch(error){if(version===quietVersion){status.textContent=error.message||'Could not save quiet hours.';retry.hidden=false;}}});
        };
        quietForm.addEventListener('submit',event=>{event.preventDefault();saveQuiet();});
        quietForm.addEventListener('change',saveQuiet);
        quietForm.addEventListener('input',event=>{if(event.target.type==='time'){clearTimeout(quietTimer);quietTimer=setTimeout(saveQuiet,450);}});
        quietForm.querySelector('[data-quiet-retry]').addEventListener('click',saveQuiet);
        const loadDeliverySettings=()=>window.PlatformAPI.notifications.rules(notificationOrgId).then(data=>{
          personalEditable=personalEditable&&data.permissions?.personal!==false;applyQuietPermission();
          const history=deliveryPanel.querySelector('[data-rule-history]');history.innerHTML='<h3>Rule change history '+info('About rule change history','Updates made by you and the notification assistant.')+'</h3>';
          for(const item of data.history||[]){const line=document.createElement('p');line.className='nc-history-entry';line.textContent=`${item.created_at} · ${item.rule_id} v${item.revision} · ${item.reason}`;history.append(line);}if(!data.history?.length)history.insertAdjacentHTML('beforeend','<p class="nc-settings-empty">No changes recorded yet.</p>');
        }).catch(error=>{deliveryPanel.querySelector('[data-rule-history]').textContent=error.message||'Could not load rule history.';});
        void loadDeliverySettings();
        const draw=()=>{
          const shown=groups.filter(g=>query||section==='all'||g.kind===section).map(g=>({...g,visible:g.definitions.filter(d=>`${g.label} ${d.label} ${d.description}`.toLowerCase().includes(query))})).filter(g=>!query||g.visible.length||g.label.toLowerCase().includes(query));
          if(sort!=='default')for(const group of shown)group.visible.sort((a,b)=>sort==='enabled'?(Number(!!(preferences.in_app[b.key]||preferences.push[b.key]))-Number(!!(preferences.in_app[a.key]||preferences.push[a.key]))||a.label.localeCompare(b.label)):a.label.localeCompare(b.label));
          const sectionNames={general:'General',messaging:'Messaging',workflows:'Workflows',documents:'Documents',custom:'Custom'};
          shown.sort((a,b)=>Object.keys(sectionNames).indexOf(a.kind)-Object.keys(sectionNames).indexOf(b.kind));
          list.innerHTML=shown.map((g,index)=>{
            const open=query||!collapsed.has(g.id),count=g.visible.length,n=columns,size=Math.floor(count/n),extra=count%n;
            return `${(section==='all'||query)&&(index===0||shown[index-1].kind!==g.kind)?`<h3 class="nc-section-title">${sectionNames[g.kind]}</h3>`:''}<section class="nc-card"><button class="nc-heading" type="button" data-nc-group="${escapeHtml(g.id)}" aria-expanded="${!!open}" aria-controls="nc-group-${index}"><i class="fas fa-chevron-down" aria-hidden="true"></i><strong>${escapeHtml(g.label)}</strong><small>${g.disabled?'Archived · ':''}${g.definitions.length}</small></button><div id="nc-group-${index}" ${open?'':'hidden'}>${count?`<div class="nc-grid" style="--nc-columns:${n}">${Array.from({length:n},(_,col)=>`<div class="nc-col"><div class="nc-colhead" aria-hidden="true"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_8afbfeae955a57","Notification") ?? "Notification")}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_ac1052388993fc","In app") ?? "In app")}</span><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_beeb4b3fee68a1","Push") ?? "Push")}</span><span></span></div>${g.visible.slice(col*size+Math.min(col,extra),(col+1)*size+Math.min(col+1,extra)).map(d=>`<div class="nc-row"><div class="nc-label"><span>${escapeHtml(d.label)}</span><span class="nc-info"><button type="button" aria-label="${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_ad67aa00bf8277",`About ${v1}`,{v1}) ?? `About ${v1}`)(escapeHtml(d.label))}" aria-describedby="nc-info-${escapeHtml(d.key)}"><i class="far fa-circle-info fas fa-info-circle" aria-hidden="true"></i></button><span class="nc-tip" role="tooltip" id="nc-info-${escapeHtml(d.key)}">${escapeHtml(d.description)}</span></span></div><div class="nc-mode" role="group" aria-label="${escapeHtml(d.label)} - In app">${[['off','−','Disabled'],['silent','○','In app'],['alerting','♪','In app with sound']].map(([value,label,title])=>`<button type="button" title="${title}" aria-label="${escapeHtml(d.label)} - ${title}" data-nc-mode="${value}" data-notification-key="${escapeHtml(d.key)}" aria-pressed="${value===(!preferences.in_app[d.key]?'off':preferences.in_app_sound[d.key]===false?'silent':'alerting')}">${value==='off'?'−':`<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" style="display:block;flex:none">${value==='silent'?'<path d="M4 6a4 4 0 0 1 8 0v4l1 2H3l1-2V6Zm2 8h4"/>':'<path d="m2 6 3 0 4-3v10l-4-3H2V6Zm9-1c2 2 2 4 0 6m2-8c3 3 3 7 0 10"/>'}</svg>`}</button>`).join('')}</div><label class="nc-switch"><input type="checkbox" role="switch" aria-label="${escapeHtml(d.label)} - Push" data-notification-key="${escapeHtml(d.key)}" data-notification-surface="push" ${preferences.push[d.key]?'checked':''}><span class="nc-track" aria-hidden="true"></span></label><span class="nc-info"><button type="button" class="nc-expand" data-nc-advanced="${escapeHtml(d.key)}" aria-label="Advanced - ${escapeHtml(d.label)}" aria-expanded="${advanced.has(d.key)}" aria-controls="nc-advanced-${escapeHtml(d.key)}" aria-describedby="nc-advanced-tip-${escapeHtml(d.key)}"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button><span class="nc-tip" role="tooltip" id="nc-advanced-tip-${escapeHtml(d.key)}">Advanced</span></span><div class="nc-advanced" id="nc-advanced-${escapeHtml(d.key)}" ${advanced.has(d.key)?'':'hidden'}>${[['in_app_bell','Bell','Show in the notification bell.'],['in_app_badge','Badge','Count unread notifications in the bell badge.'],['email','Email','Email delivery.'],['sms','SMS','Text message delivery.'],['celebration','Confetti','Show a celebration in the app.'],['toast','Toast','Show a brief message in the app.'],['audio','Audio','Play a notification sound.']].map(([surface,label,tip])=>`<span class="nc-option nc-info"><span>${label}</span><label class="nc-switch"><input type="checkbox" role="switch" aria-label="${escapeHtml(d.label)} - ${label}" aria-describedby="nc-tip-${surface}-${escapeHtml(d.key)}" data-notification-key="${escapeHtml(d.key)}" data-notification-surface="${surface}" ${preferences[surface][d.key]?'checked':''} ${surface.startsWith('in_app_')&&!preferences.in_app[d.key]?'disabled':''}><span class="nc-track" aria-hidden="true"></span></label><span class="nc-tip" role="tooltip" id="nc-tip-${surface}-${escapeHtml(d.key)}">${tip}</span></span>`).join('')}${registration?.advanced(d)||''}</div></div>`).join('')}</div>`).join('')}</div>`:`<div class="nc-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_72b107c03a2294","No notifications declared in this workflow yet.") ?? "No notifications declared in this workflow yet.")}</div>`}</div></section>`;
          }).join('')||`<div class="nc-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_d88f1fd665ce8e","No notifications here yet. Describe what you need to the FirstMate assistant to add one.") ?? "No notifications here yet. Describe what you need to the FirstMate assistant to add one.")}</div>`;
          registration?.decorate();
        };
        const save=async()=>{
          if(saving)return;saving=true;retry.hidden=true;
          try{
            while(surfaces.some(surface=>Object.keys(pending[surface]).length)){
              const patch={...Object.fromEntries(surfaces.map(surface=>[surface,{...pending[surface]}])),custom_keys:[...new Set([...Object.keys(pending.in_app),...Object.keys(pending.push)].filter(key=>key.startsWith('event.')))]};
              for(const surface of surfaces)Object.keys(patch[surface]).forEach(k=>delete pending[surface][k]);
              status.textContent=(globalThis.PlatformLanguage?.text("settings","m_ea600c018fb36c","Saving…") ?? "Saving…");status.dataset.error='false';
              try{await window.PlatformAPI.notifications.savePreferences(notificationOrgId,patch,notificationBranchId);}
              catch(error){for(const surface of surfaces)pending[surface]={...patch[surface],...pending[surface]};throw error;}
            }
            status.textContent=(globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved");
            window.PlatformNotifications?.load?.(currentOrgId(),{branchId:currentBranchId(),includeDismissed:true,silent:true})?.catch?.(()=>{});
          }catch(error){status.textContent=error?.message||'Could not save notification preferences.';status.dataset.error='true';retry.hidden=false;}
          finally{saving=false;}
        };
        shell.addEventListener('click',event=>{
          const mode=event.target.closest('[data-nc-mode]'),expander=event.target.closest('[data-nc-advanced]');
          if(expander){
            const key=expander.dataset.ncAdvanced,open=!advanced.has(key);
            open?advanced.add(key):advanced.delete(key);
            expander.setAttribute('aria-expanded',String(open));
            document.getElementById(expander.getAttribute('aria-controls')).hidden=!open;
          }
          if(!mode)return;
          const key=mode.dataset.notificationKey,value=mode.dataset.ncMode;
          preferences.in_app[key]=pending.in_app[key]=value!=='off';
          if(value!=='off'){preferences.in_app_sound[key]=pending.in_app_sound[key]=value==='alerting';preferences.audio[key]=pending.audio[key]=value==='alerting';}
          if(value!=='off'){const audio=mode.closest('.nc-row').querySelector('input[data-notification-surface=audio]');if(audio)audio.checked=value==='alerting';}
          mode.parentElement.querySelectorAll('button').forEach(button=>button.setAttribute('aria-pressed',String(button===mode)));
          mode.closest('.nc-row').querySelectorAll('.nc-advanced input[data-notification-surface^=in_app_]').forEach(control=>control.disabled=value==='off');
          void save();
        });
        shell.addEventListener('change',event=>{
          const input=event.target.closest('input[data-notification-key]');if(!input)return;
          const key=input.dataset.notificationKey,surface=input.dataset.notificationSurface;
          preferences[surface][key]=pending[surface][key]=input.checked;
          if(surface==='audio'){preferences.in_app_sound[key]=pending.in_app_sound[key]=input.checked;input.closest('.nc-row').querySelectorAll('[data-nc-mode]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.ncMode===(!preferences.in_app[key]?'off':input.checked?'alerting':'silent'))));}
          void save();
        });
        shell.addEventListener('click',event=>{const tab=event.target.closest('[data-nc-tab]'),group=event.target.closest('[data-nc-group]');if(tab){section=tab.dataset.ncTab;showNotificationSettings(false);shell.querySelectorAll('[data-nc-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b===tab)));draw();}if(group){const id=group.dataset.ncGroup;collapsed.has(id)?collapsed.delete(id):collapsed.add(id);draw();}});
        shell.querySelector('input[type=search]').addEventListener('input',event=>{query=event.target.value.trim().toLowerCase();draw();});
        const positionTip=event=>{const info=event.target.closest('.nc-info');if(!info)return;requestAnimationFrame(()=>{const tip=info.querySelector('.nc-tip');if(!tip)return;const rect=info.getBoundingClientRect();if(info.querySelector('.nc-expand')){rect.x+=(rect.width-12)/2;rect.y+=(rect.height-12)/2;rect.width=rect.height=12;}const size=tip.getBoundingClientRect(),left=Math.max(8,Math.min(rect.left+rect.width/2-size.width/2,innerWidth-size.width-8)),below=rect.top<size.height+15;tip.style.left=left+'px';tip.style.top=(below?rect.bottom+7:rect.top-size.height-7)+'px';tip.dataset.below=String(below);tip.style.setProperty('--arrow-left',Math.max(8,Math.min(size.width-8,rect.left+rect.width/2-left))+'px');});};
        shell.addEventListener('mouseover',positionTip);shell.addEventListener('focusin',positionTip);shell.addEventListener('click',positionTip);
        retry.addEventListener('click',save);
        for(const action of ['enable','disable'])shell.querySelector(`[data-nc-${action}]`)?.addEventListener('click',async event=>{event.currentTarget.disabled=true;try{const result=await window.PlatformPush[action]();status.textContent=action==='disable'?'Push disabled on this phone.':result?.granted?'Push enabled on this phone.':result?.reason||'Allow notifications in your phone settings.';}catch(error){status.textContent=error?.message||'Could not update phone notifications.';}finally{event.target.disabled=false;}});
        shell.querySelector('[data-nc-sort]').addEventListener('change',event=>{sort=event.target.value;draw();});
        const body=shell.querySelector('.nc-body'),prompt=shell.querySelector('#nc-prompt'),chatLog=shell.querySelector('.nc-conversation'),chatStatus=shell.querySelector('.nc-chat-status'),send=shell.querySelector('.nc-compose button');
        const resizePrompt=()=>{prompt.style.height='40px';prompt.style.height=Math.min(170,Math.max(40,prompt.scrollHeight))+'px';prompt.style.overflowY=prompt.scrollHeight>170?'auto':'hidden';};
        prompt.addEventListener('input',resizePrompt);
        prompt.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();shell.querySelector('.nc-compose').requestSubmit();}});
        const chatKey=`notification-chat-v2:${notificationOrgId}:${notificationBranchId}:${window.Portal?.currentUser?.id||window.__APP?.userId||''}`;
        const chat=paneNotifications.__notificationChat?.key===chatKey?paneNotifications.__notificationChat:{key:chatKey,threadId:'',messages:[],pending:false,ready:false};
        paneNotifications.__notificationChat=chat;
        const renderChat=()=>{
          if(!shell.isConnected)return;
          chatLog.innerHTML=chat.messages.length?chat.messages.map(message=>window.FirstMateAgentChat?.messageHtml?.(message,{prefix:'nc'})||`<div class="nc-msg ${message.role==='user'?'user':'assistant'}">${escapeHtml(message.content)}</div>`).join(''):`<div class="nc-welcome"><span class="nc-logo" aria-hidden="true"></span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_df3c479fb5f083","Describe a notification you&#39;d like to receive") ?? "Describe a notification you&#39;d like to receive")}</strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_cd644ee227567f"," I’ll check what already exists, then help you configure it.") ?? " I’ll check what already exists, then help you configure it.")}</div>`;
          window.FirstMateAgentChat?.bindActions?.(chatLog,chat.messages);
          send.disabled=chat.pending||!chat.ready;prompt.disabled=!chat.ready; shell.querySelector('[data-nc-new]').disabled=chat.pending;
          if(chat.pending)chatStatus.textContent=(globalThis.PlatformLanguage?.text("settings","m_b683b7eadfeb6e","FirstMate is working…") ?? "FirstMate is working…");
          chatLog.scrollTop=chatLog.scrollHeight;
        };
        chat.render=renderChat;window.FirstMateAgentChat?.injectBaseCss?.('nc');renderChat();
        shell.querySelector('[data-nc-add]').addEventListener('click',()=>registration?.open().catch(error=>{status.textContent=error.message;status.dataset.error='true';}));
        shell.querySelector('[data-nc-new]').addEventListener('click',()=>{if(chat.pending)return;chat.threadId='';chat.messages=[];try{sessionStorage.removeItem(chatKey);}catch{}chatStatus.textContent='';renderChat();prompt.focus();});
        const refreshNotifications=async()=>{
          const fresh=await window.PlatformAPI.notifications.preferences(notificationOrgId,notificationBranchId);
          if(!shell.isConnected)return;
          Object.assign(result,fresh);groups=buildGroups(fresh);for(const surface of surfaces)Object.assign(preferences[surface],fresh.preferences?.[surface]||{});await registration?.reload();await loadDeliverySettings();draw();
        };
        const {notificationRegistration}=await import('/libraries/apps/settings/notification-registration.js');
        registration=await notificationRegistration({shell,orgId:notificationOrgId,api:window.PlatformAPI.notifications,escapeHtml,refresh:refreshNotifications,getDefinitions:()=>groups.flatMap(g=>g.definitions),getSettings:()=>result});
        shell.querySelector('.nc-compose').addEventListener('submit',async event=>{
          event.preventDefault();const message=prompt.value.trim();if(!message||chat.pending||!chat.ready)return;
          if(saving){chatStatus.textContent=(globalThis.PlatformLanguage?.text("settings","m_249d1f14fb2a4d","Wait for your notification choices to finish saving, then send.") ?? "Wait for your notification choices to finish saving, then send.");return;}
          chat.pending=true;prompt.value='';resizePrompt();chat.messages.push({id:'local-'+Date.now(),role:'user',content:message});renderChat();
          try{
            if(!chat.threadId){const created=await window.PlatformAPI.notificationAssistant.createThread(notificationOrgId,{branch_id:notificationBranchId,subject_id:'notifications'});chat.threadId=created.thread.id;try{sessionStorage.setItem(chatKey,chat.threadId);}catch{}}
            const reply=await window.PlatformAPI.notificationAssistant.send(notificationOrgId,chat.threadId,{message,branch_id:notificationBranchId},{signal:AbortSignal.timeout(300000)});
            if(reply.assistant_message)chat.messages.push(reply.assistant_message);
            chatStatus.textContent=reply.status==='failed'?'The assistant could not finish. You can continue the conversation.':'';
            await refreshNotifications();
          }catch(error){
            chatStatus.textContent=error?.message||'Could not reach the assistant. Your conversation is kept.';
            // Refresh durable history after an uncertain response before the user retries.
            if(chat.threadId)try{const saved=await window.PlatformAPI.notificationAssistant.thread(notificationOrgId,chat.threadId);chat.messages=saved.messages||chat.messages;}catch{}
            prompt.value=message;resizePrompt();
          }finally{chat.pending=false;chat.render?.();}
        });
        const startClassicChat=()=>void (async()=>{
          if(chat.ready){renderChat();return;}
          try{
            // Basic portal pages do not preload the expanded assistant assets.
            for(const [globalName,path] of [['FirstMateAgentChat','agent-chat/agent-chat.js']]){
              if(window[globalName])continue;
              await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/'+path;script.onload=resolve;script.onerror=()=>reject(Error('Could not load the assistant. Reload the page to try again.'));document.head.appendChild(script);});
            }
            window.FirstMateAgentChat.injectBaseCss('nc');
            const context=await window.PlatformAPI.notificationAssistant.context(notificationOrgId);
            if(context.settings?.enabled===false)throw Error('The FirstMate assistant is disabled in company settings.');
            try{chat.threadId=sessionStorage.getItem(chatKey)||'';}catch{}
            if(chat.threadId){try{const saved=await window.PlatformAPI.notificationAssistant.thread(notificationOrgId,chat.threadId);chat.messages=saved.messages||[];}catch(error){if(error?.status===404||error?.status===403){chat.threadId='';try{sessionStorage.removeItem(chatKey);}catch{}}else throw error;}}
            chat.ready=true;chatStatus.textContent='';
          }catch(error){chatStatus.textContent=error?.message||'The assistant is unavailable for this account.';}
          renderChat();
        })();
        const resize=()=>{const next=Math.max(1,Math.min(3,Math.floor(shell.querySelector('.nc-results').clientWidth/440)));if(next!==columns){columns=next;draw();}};
        paneNotifications.__notificationResize=new ResizeObserver(resize);paneNotifications.__notificationResize.observe(shell);draw();resize();
        // GP-680: the assistant is the agentic workspace (FirstMateAgenticFlow's card, the flow `notifications`): the
        // conversation floats on the left on the page's own background, with no panel or divider, and the notifications sit
        // in a card beside it. It is the person's own conversation (agent.subject `person`) and the top bar's assistant
        // button opens and closes it. Without the assistant app or that flow, the panel on the right as before.
        const player=await notificationAgentPlayer(notificationOrgId);
        if(!player||paneNotifications.querySelector('.nc-shell')!==shell){if(shell.isConnected)startClassicChat();return;}
        const toolbar=shell.querySelector('.nc-toolbar'),host=document.createElement('div');
        host.className='nc-agentic';host.hidden=true;
        toolbar.before(host);
        let handle=null,releaseDock=null,mounted=false,closed=false;
        const closeAgent=()=>{
          if(closed)return;closed=true;
          if(paneNotifications.__notificationAgent===agent)delete paneNotifications.__notificationAgent;
          releaseDock?.();releaseDock=null;
          try{handle?.close({quiet:true});}catch{}
          window.PlatformAssistant?.dock?.syncButton?.();
        };
        const agent={close:closeAgent};
        paneNotifications.__notificationAgent=agent;
        const fallBack=error=>{
          if(mounted||closed)return;
          console.warn('[notifications] the agentic workspace could not open; the panel instead',error);
          closeAgent();host.remove();if(shell.isConnected)startClassicChat();
        };
        try{
          handle=player.open(host,{
            orgId:notificationOrgId,flowId:NOTIFICATION_FLOW,card:true,style:{chat_side:'left',chat_width:30},tabs:['notifications'],open:'notifications',
            widgets:{notifications:{mount:el=>{
              // The toolbar, the list and the delivery settings move into the card, as they are: their listeners are on the shell.
              const widget=document.createElement('div');widget.className='nc-widget';
              widget.append(toolbar,body,deliveryPanel);el.append(widget);
              mounted=true;host.hidden=false;shell.classList.add('is-agentic');shell.querySelector('.nc-assistant')?.remove();
              resize();
              return {refresh(){void refreshNotifications().catch(()=>{});}};
            }}},
            // What the agent saved shows in the list.
            onReply:()=>{void refreshNotifications().catch(()=>{});},
            onError:fallBack
          });
          if(closed){handle.close({quiet:true});return;}
          releaseDock=window.PlatformAssistant?.dock?.host?.(handle.element,{tray:true,isOpen:()=>!handle.chatHidden,toggle:()=>handle.setChatHidden(!handle.chatHidden)})||null;
        }catch(error){fallBack(error);}
      }catch(error){paneNotifications.innerHTML=`<div class="my-settings-status" role="alert">${escapeHtml(error?.message||'Notification settings could not be loaded.')}</div>`;}
    }
    window.Portal?.navigation?.registerHandler?.('company-settings', {
      priority:350,
      apply:(route) => {
        if (route.tab !== 'company_settings') return;
        const location = normalizeSettingsLocation(route);
        if (openFeedbackAppFor(location) || openFormsTemplatesFor(location)) return;
        const next = location.sub === 'payments' && tabAllowed('money') ? 'money' : (tabAllowed(location.sub) ? location.sub : defaultActiveTab);
        // Re-render even when the top-level settings tab did not change: its
        // nested route (view/entity/workflow step) may have moved via Back.
        setSubTab(next, { updateRoute:false, settingsView:location.settingsView });
        // On a phone: a link to a category is its page; Settings itself is the list.
        settingsWrap.dataset.at = settingsWrap.dataset.size === 'small' && !location.sub ? 'list' : 'page';
      }
    });

    async function renderMySettings(){
      if (!paneMySettings || paneMySettings.dataset.mySettingsLoading === '1') return;
      paneMySettings.dataset.mySettingsLoading = '1';
      paneMySettings.innerHTML = `<div class="my-settings-status"><i class="fas fa-spinner fa-spin"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_5dfbfde9b4da49"," Loading your settings…") ?? " Loading your settings…")}</div>`;
      try {
        const result = await window.PlatformAPI?.preferences?.get?.();
        const preferences = result?.preferences || { language:null, auto_translate_messages:false, sidebar_width:250 };
        const leftColumnSwitch = (key, label, description, enabled) => `<label class="my-settings-row"><span><strong>${label}</strong><small>${description}</small></span><span style="display:flex;justify-content:flex-end"><span class="li-switch"><input type="checkbox" data-my-${key} ${enabled ? 'checked' : ''}><span class="li-slider"></span></span></span></label>`;
        const sidebarWidthApi = window.Portal?.sidebarWidth;
        const sidebarWidth = sidebarWidthApi?.normalize?.(preferences.sidebar_width) || 250;
        paneMySettings.innerHTML = `
          <div class="my-settings-shell">
            <div class="my-settings-hero">
              <div class="my-settings-icon"><i class="fas fa-user-gear"></i></div>
              <div><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_6e5a74a20b5ea1","My Settings") ?? "My Settings")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_e7887f91707b25","Personal preferences for your account. These do not change settings for anyone else.") ?? "Personal preferences for your account. These do not change settings for anyone else.")}</p></div>
            </div>
            <div class="my-settings-group">
              <h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_7be4e66b6de94c","Language &amp; translation") ?? "Language &amp; translation")}</h4>
              <label class="my-settings-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_6a345cd0072503","Interface language") ?? "Interface language")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_338ca4c4d53ee1","Use the company language or choose your own. Reports use the company language.") ?? "Use the company language or choose your own. Reports use the company language.")}</small></span>
                <select class="cs-in" data-interface-locale>${languageOptions(preferences.interface_locale, {inherit:true, companyLocale:preferences.company_locale})}</select>
              </label>
              <label class="my-settings-row" data-my-translation-row>
                <span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_1c783adbd1d4a5","Message translation language") ?? "Message translation language")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_c7cb58bc75e592","Messages in other detected languages can be translated into this language.") ?? "Messages in other detected languages can be translated into this language.")}</small></span>
                <select class="cs-in" data-my-language>${languageOptions(preferences.language, {inherit:true, translation:true, companyLocale:preferences.company_locale})}</select>
              </label>
              <label class="my-settings-row" data-my-translation-row>
                <span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_c4030f56eb495c","Show translations automatically") ?? "Show translations automatically")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_4405a3f8c91aac","Foreign-language messages open translated. You can still toggle each message back to its original text.") ?? "Foreign-language messages open translated. You can still toggle each message back to its original text.")}</small></span>
                <span style="display:flex;justify-content:flex-end"><span class="li-switch"><input type="checkbox" data-my-auto-translate ${String(preferences.auto_translate_messages ? 'checked' : '')}><span class="li-slider"></span></span></span>
              </label>
            </div>
            <div class="my-settings-group" data-my-left-column-group>
              <h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_2805026f294644","Appearance") ?? "Appearance")}</h4>
              <label class="my-settings-row">
                <span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_7af6be7c241afb","Left column width") ?? "Left column width")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_579ea823971e41","Adjust the global navigation column. Changes preview immediately and apply to every portal app.") ?? "Adjust the global navigation column. Changes preview immediately and apply to every portal app.")}</small></span>
                <span class="my-settings-range">
                  <input type="range" min="${String(sidebarWidthApi?.min || 220)}" max="${String(sidebarWidthApi?.max || 420)}" step="1" value="${String(sidebarWidth)}" data-my-sidebar-width aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_7af6be7c241afb","Left column width") ?? "Left column width")}">
                  <output data-my-sidebar-width-output>${((v8) => globalThis.PlatformLanguage?.htmlText("settings","m_ef860388a2f75f",`${v8}px`,{v8}) ?? `${v8}px`)(sidebarWidth)}</output>
                </span>
              </label>
            </div>
            <div class="my-settings-group" data-my-left-column-group>
              <h4>${(globalThis.PlatformLanguage?.htmlText("settings","m_292b7ebd649d77","Left column") ?? "Left column")}</h4>
              <p class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_d14f58ab8ec89a","Choose the tabs and layout you see. These preferences only affect your account.") ?? "Choose the tabs and layout you see. These preferences only affect your account.")}</p>
              ${leftColumnSwitch('left-column-apps', 'Apps', 'Show your app navigation.', preferences.left_column_apps !== false)}
              ${leftColumnSwitch('left-column-todo-list', 'To Dos', 'Show your action items.', preferences.left_column_todo_list === true)}
              ${leftColumnSwitch('left-column-channels', 'Channels', 'Show channel conversations on desktop when Channels is available.', preferences.left_column_channels === true)}
              ${leftColumnSwitch('left-column-agents', 'Agents', 'Show agent conversations on desktop when the assistant is available.', preferences.left_column_agents === true)}
              <label class="my-settings-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_1a291e7380a4b2","Default tab") ?? "Default tab")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_8e6a32a6e55da1","Opens when you enter the portal, if available.") ?? "Opens when you enter the portal, if available.")}</small></span><select class="cs-in" data-my-left-column-default-mode><option value="apps">${(globalThis.PlatformLanguage?.htmlText("settings","m_66652419b041ca","Apps") ?? "Apps")}</option><option value="todo">${(globalThis.PlatformLanguage?.htmlText("settings","m_4bec39f8fa90dd","To Dos") ?? "To Dos")}</option><option value="channels">${(globalThis.PlatformLanguage?.htmlText("settings","m_dc8b4f6c066b30","Channels") ?? "Channels")}</option><option value="agents">${(globalThis.PlatformLanguage?.htmlText("settings","m_4380914ceeac71","Agents") ?? "Agents")}</option></select></label>
              <label class="my-settings-row"><span><strong>Sidebar behavior</strong><small>Adaptive expands on hover. Instant tooltips keeps the collapsed menu narrow and shows item names immediately; click the edge control to expand. Locked stays where you leave it and toggles on click. Forced modes hide the edge control and keep one size.</small></span><select class="cs-in" data-my-left-column-behavior><option value="adaptive">Adaptive</option><option value="tooltip">Instant tooltips</option><option value="locked">Locked</option><option value="forced_collapsed">Forced shrunk</option><option value="forced_expanded">Forced expanded</option></select></label>
              <h4>Adaptive tabs</h4>
              <p class="cs-note">In Adaptive mode, choose which tabs collapse to the narrow rail. Turn a tab off to keep its list expanded.</p>
              ${[['apps', 'Apps'], ['todo', 'To Dos'], ['channels', 'Channels'], ['agents', 'Agents']].map(([mode, label]) => leftColumnSwitch('collapse-' + mode, label, 'Automatically collapse the ' + label + ' list.', preferences.left_column_auto_collapse?.[mode] ?? (preferences.always_collapsible_left_column === true))).join('')}
              ${leftColumnSwitch('resizable-left-column', 'Drag to resize', 'Drag the column edge to adjust its width.', preferences.resizable_left_column !== false)}
              <label class="my-settings-row"><span><strong>${(globalThis.PlatformLanguage?.htmlText("settings","m_4c565950971cc1","Temporary expansion") ?? "Temporary expansion")}</strong><small>${(globalThis.PlatformLanguage?.htmlText("settings","m_cc91515ec0ede8","Choose how the compact rail expands on hover.") ?? "Choose how the compact rail expands on hover.")}</small></span><select class="cs-in" data-my-left-column-expansion-mode><option value="resize">${(globalThis.PlatformLanguage?.htmlText("settings","m_2bb9b8e0d8a0ae","Resize page") ?? "Resize page")}</option><option value="overlap">${(globalThis.PlatformLanguage?.htmlText("settings","m_a974f0e4a935ab","Overlap page") ?? "Overlap page")}</option></select></label>
            </div>
            <div class="li-actions">
              <button class="cs-btn primary" type="button" data-my-settings-save><i class="fas fa-check"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_c4dc5a216e70af"," Save my settings") ?? " Save my settings")}</button>
              <span class="my-settings-status" data-my-settings-status></span>
            </div>
          </div>`;
        if (!canInterfaceLanguage || !window.PlatformLanguage?.enabled?.()) paneMySettings.querySelector('[data-interface-locale]')?.closest('label')?.remove();
        if (!canMessageTranslation) paneMySettings.querySelectorAll('[data-my-translation-row]').forEach(row => row.remove());
        if (!canLeftColumnSettings) paneMySettings.querySelectorAll('[data-my-left-column-group]').forEach(group => group.remove());
        paneMySettings.querySelectorAll('.my-settings-group').forEach(group => { if (!group.querySelector('input, select, button')) group.remove(); });
        if (canLeftColumnSettings) paneMySettings.querySelector('[data-my-left-column-behavior]').value = preferences.left_column_behavior || 'adaptive';
        if (canLeftColumnSettings) paneMySettings.querySelector('[data-my-left-column-default-mode]').value = preferences.left_column_default_mode || 'apps';
        if (canLeftColumnSettings) paneMySettings.querySelector('[data-my-left-column-expansion-mode]').value = preferences.left_column_expansion_mode || 'resize';
        const sidebarWidthInput = paneMySettings.querySelector('[data-my-sidebar-width]');
        const sidebarWidthOutput = paneMySettings.querySelector('[data-my-sidebar-width-output]');
        sidebarWidthInput?.addEventListener('input', () => {
          const width = sidebarWidthApi?.apply?.(sidebarWidthInput.value) || Number(sidebarWidthInput.value);
          sidebarWidthOutput.textContent = ((v0) => globalThis.PlatformLanguage?.text("settings","m_0888cfd878af79",`${v0}px`,{v0}) ?? `${v0}px`)(width);
        });
        paneMySettings.querySelector('[data-my-settings-save]')?.addEventListener('click', async () => {
          const button = paneMySettings.querySelector('[data-my-settings-save]');
          const status = paneMySettings.querySelector('[data-my-settings-status]');
          try {
            button.disabled = true;
            status.textContent = (globalThis.PlatformLanguage?.text("settings","m_ea600c018fb36c","Saving…") ?? "Saving…");
            const previousLocale = window.PlatformLanguage?.context?.().locale;
            const saved = await window.PlatformAPI.preferences.patch({
              ...(paneMySettings.querySelector('[data-interface-locale]') ? { interface_locale: paneMySettings.querySelector('[data-interface-locale]').value || null } : {}),
              ...(canMessageTranslation ? {
                language: paneMySettings.querySelector('[data-my-language]').value || null,
                auto_translate_messages: paneMySettings.querySelector('[data-my-auto-translate]').checked,
              } : {}),
              ...(canLeftColumnSettings ? {
                sidebar_width: Number(sidebarWidthInput?.value || sidebarWidth),
                left_column_apps: paneMySettings.querySelector('[data-my-left-column-apps]').checked,
                left_column_todo_list: paneMySettings.querySelector('[data-my-left-column-todo-list]').checked,
                left_column_channels: paneMySettings.querySelector('[data-my-left-column-channels]').checked,
                left_column_agents: paneMySettings.querySelector('[data-my-left-column-agents]').checked,
                left_column_behavior: paneMySettings.querySelector('[data-my-left-column-behavior]').value,
              ...(paneMySettings.querySelector('[data-my-left-column-behavior]').value === 'locked' && window.Portal?.currentUser?.identity?.preferences?.left_column_behavior !== 'locked'
                  ? { left_column_locked_expanded: window.Portal?.sidebarMode?.expanded?.() === true } : {}),
                left_column_default_mode: paneMySettings.querySelector('[data-my-left-column-default-mode]').value,
                left_column_auto_collapse: Object.fromEntries(['apps', 'todo', 'channels', 'agents'].map(mode => [mode, paneMySettings.querySelector('[data-my-collapse-' + mode + ']').checked])),
                resizable_left_column: paneMySettings.querySelector('[data-my-resizable-left-column]').checked,
                left_column_expansion_mode: paneMySettings.querySelector('[data-my-left-column-expansion-mode]').value
              } : {})
            });
            if (window.Portal?.currentUser?.identity) {
              window.Portal.currentUser.identity.preferences = saved.preferences;
            }
            status.textContent = (globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved");
            showToast((globalThis.PlatformLanguage?.text("settings","m_fc775fed3419bd","Preferences saved") ?? "Preferences saved"), (globalThis.PlatformLanguage?.text("settings","m_97127637690c18","Your personal settings were updated.") ?? "Your personal settings were updated."), true);
            window.dispatchEvent(new CustomEvent('fm:user-preferences:updated', { detail:{ preferences:saved.preferences } }));
            await window.PlatformLanguage?.refresh?.();
            if (previousLocale !== window.PlatformLanguage?.context?.().locale) window.location.reload();
          } catch (error) {
            status.textContent = error?.message || 'Could not save.';
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), error?.message || 'Could not save your preferences.', false);
          } finally {
            button.disabled = false;
          }
        });
      } catch (error) {
        paneMySettings.innerHTML = `<div class="my-settings-status" style="color:#b42318">${escapeHtml(error?.message || 'Your settings could not be loaded.')}</div>`;
      } finally {
        delete paneMySettings.dataset.mySettingsLoading;
      }
    }

    function renderCallsSettings(){
      if (!paneCalls || paneCalls.dataset.crmMounted === '1') return;
      if (!window.FirstMateCrmSettings?.mount) {
        paneCalls.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_3d508053781a89","Calls settings failed to load.") ?? "Calls settings failed to load.")}</div>`;
        return;
      }
      window.FirstMateCrmSettings.mount(paneCalls, {
        orgId: currentOrgId(),
        branchId: currentBranchId(),
        showToast,
        fixedView:'calls',
        views:['calls'],
        routeSub:'calls'
      });
    }

    const configurationViewIds = ['custom_fields', 'terminology', 'projects', 'celebrations', 'insights', 'apps'];
    let configurationView = '';
    function renderConfigurationApps(host){
      if (!host) return;
      const catalog = (window.Portal?.appCatalog?.list?.() || []).slice().sort((a, b) => String(a.label || '').localeCompare(String(b.label || '')));
      injectCSS('configuration_apps', `
        .configuration-apps{display:grid;gap:14px}.configuration-apps-head{display:grid;gap:5px}.configuration-apps-head h3{margin:0;color:#101828;font-size:20px}.configuration-apps-head p{margin:0;color:#667085;font-size:11px;font-weight:750;line-height:1.45}
        .configuration-app-search{position:relative;display:flex;align-items:center;max-width:620px}.configuration-app-search i{position:absolute;left:13px;color:#98a2b3}.configuration-app-search input{width:100%;height:42px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:10px;background:#fff;padding:0 12px 0 38px;color:#101828;font:800 12px/1 inherit;outline:0}.configuration-app-search input:focus{border-color:#84adff;box-shadow:0 0 0 3px #d1e0ff}
        .configuration-app-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:9px}.configuration-app{display:grid;grid-template-columns:40px minmax(0,1fr) auto;align-items:center;gap:10px;border:1px solid #e4e7ec;border-radius:11px;background:#fff;padding:11px;text-align:left;cursor:pointer}.configuration-app:hover,.configuration-app:focus-visible{border-color:#84adff;box-shadow:0 2px 8px rgba(16,24,40,.06);outline:0}.configuration-app-icon{display:grid;place-items:center;width:40px;height:40px;border-radius:10px;background:#f2f4f7;color:#475467;font-size:16px}.configuration-app-copy{min-width:0}.configuration-app-copy strong{display:block;overflow:hidden;color:#344054;font-size:12px;text-overflow:ellipsis;white-space:nowrap}.configuration-app-copy span{display:block;margin-top:3px;overflow:hidden;color:#667085;font-size:9.5px;font-weight:750;text-overflow:ellipsis;white-space:nowrap}.configuration-app-action{color:#667085;font-size:10px;font-weight:900}.configuration-app-empty{grid-column:1/-1;border:1px dashed #d0d5dd;border-radius:11px;background:#f9fafb;padding:28px;text-align:center;color:#667085;font-size:11px;font-weight:850}
      `);
      const draw = (query = '') => {
        const needle = String(query || '').trim().toLowerCase();
        const matches = catalog.filter((entry) => !needle || `${entry.label || ''} ${entry.description || ''} ${entry.stub || ''} ${entry.category || ''} ${entry.key || ''}`.toLowerCase().includes(needle));
        const list = host.querySelector('[data-configuration-app-list]');
        if (!list) return;
        list.innerHTML = matches.map((entry) => `<button class="configuration-app" type="button" data-configuration-app="${escapeHtml(entry.key)}"><span class="configuration-app-icon"><i class="fas ${escapeHtml(entry.icon || 'fa-circle')}"></i></span><span class="configuration-app-copy"><strong>${escapeHtml(entry.label || entry.key)}</strong><span>${escapeHtml(entry.stub || entry.description || entry.category || '')}</span></span><span class="configuration-app-action">${entry.enabled && entry.tabId ? 'Open' : 'View'}</span></button>`).join('') || `<div class="configuration-app-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_31c05eed47e0eb","No apps match this search.") ?? "No apps match this search.")}</div>`;
        list.querySelectorAll('[data-configuration-app]').forEach((button) => button.addEventListener('click', () => {
          const entry = catalog.find((item) => item.key === button.dataset.configurationApp);
          if (!entry) return;
          const setupRequired = entry.enabled && entry.setup?.mode === 'required' && entry.setup?.status !== 'complete';
          if (entry.enabled && entry.tabId && !setupRequired) window.Portal?.navigation?.navigate?.({ tab:entry.tabId, sub:null, settingsView:null, settingsEntity:null }, { source:'configuration-apps', ownedKeys:['tab'] });
          else window.Portal?.appCatalog?.open?.(entry.key, { source:'configuration-apps' });
        }));
      };
      host.innerHTML = `<section class="configuration-apps"><header class="configuration-apps-head"><h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_66652419b041ca","Apps") ?? "Apps")}</h3><p>${(globalThis.PlatformLanguage?.htmlText("settings","m_4b67fa8b0a0635","Search the apps available to your organization and open the one you need.") ?? "Search the apps available to your organization and open the one you need.")}</p></header><label class="configuration-app-search"><i class="fas fa-magnifying-glass"></i><input type="search" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_8561fb5599f851","Search apps, like Canvassing or Web Editor") ?? "Search apps, like Canvassing or Web Editor")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_76dcd11f27c6fe","Search apps") ?? "Search apps")}" data-configuration-app-search></label><div class="configuration-app-list" data-configuration-app-list></div></section>`;
      const search = host.querySelector('[data-configuration-app-search]');
      search?.addEventListener('input', () => draw(search.value));
      draw();
    }
    function renderConfiguration(options = {}){
      if (!paneConfiguration) return;
      const availableViews = [
        ...(canCustomFields ? [{ id:'custom_fields', label:(globalThis.PlatformLanguage?.text("settings","m_3a9d40bf76584b","Custom Fields") ?? "Custom Fields") }] : []),
        ...(canTerminology ? [{ id:'terminology', label:(globalThis.PlatformLanguage?.text("settings","m_172e88e9e61719","Terminology") ?? "Terminology") }] : []),
        { id:'projects', label:(globalThis.PlatformLanguage?.text("settings","m_19156e80fc8a6e","Projects") ?? "Projects") },
        { id:'celebrations', label:(globalThis.PlatformLanguage?.text("settings","m_ef207345c8196c","Celebrations") ?? "Celebrations") },
        { id:'insights', label:(globalThis.PlatformLanguage?.text("settings","m_5430e6902b900e","Insights") ?? "Insights") },
        { id:'apps', label:(globalThis.PlatformLanguage?.text("settings","m_66652419b041ca","Apps") ?? "Apps") }
      ];
      const nestedSections = availableSettingsSections.filter((section) => section.parent === 'configuration');
      const requestedView = String(options.view || readSettingsRoute().settingsView || '').trim();
      const nextView = availableViews.some((view) => view.id === requestedView)
        ? requestedView
        : (availableViews.some((view) => view.id === configurationView) ? configurationView : availableViews[0].id);
      if (paneConfiguration.dataset.configurationMounted !== '1') {
        paneConfiguration.dataset.configurationMounted = '1';
        paneConfiguration.innerHTML = `<nav class="fm-settings-subtabs" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_030b523f2428e2","Configuration settings") ?? "Configuration settings")}">${String(availableViews.map((view) => `<button class="fm-settings-subtab" type="button" data-configuration-view="${view.id}">${view.label}</button>`).join(''))}${String(nestedSections.map((section) => `<button class="fm-settings-subtab" type="button" data-configuration-section="${section.id}">${escapeHtml(sectionTitle(section))}</button>`).join(''))}</nav><div data-configuration-pane="custom_fields" ${String(canCustomFields ? '' : 'hidden')}></div><div data-configuration-pane="terminology" ${String(canTerminology ? '' : 'hidden')}></div><div data-configuration-pane="projects"></div><div data-configuration-pane="celebrations"></div><div data-configuration-pane="insights"></div><div data-configuration-pane="apps"></div>`;
        paneCustomFields = paneConfiguration.querySelector('[data-configuration-pane="custom_fields"]');
        paneTerminology = paneConfiguration.querySelector('[data-configuration-pane="terminology"]');
        paneConfiguration.querySelectorAll('[data-configuration-section]').forEach((button) => button.addEventListener('click', () => {
          if (!window.Portal?.navigation?.applying) setSubTab(button.dataset.configurationSection);
        }));
        paneConfiguration.querySelectorAll('[data-configuration-view]').forEach((button) => button.addEventListener('click', () => {
          if (window.Portal?.navigation?.applying) return;
          // From a nested section (Project Scopes), a view button returns to Configuration first.
          if (activeTab !== 'configuration') setSubTab('configuration', { settingsView:button.dataset.configurationView, updateRoute:false });
          renderConfiguration({ view:button.dataset.configurationView });
          writeSettingsRoute({ sub:'configuration', settingsView:button.dataset.configurationView, settingsEntity:'' }, { history:'push', source:'configuration-settings-view', ownedKeys:['sub','settingsView','settingsEntity'] });
        }));
      }
      if (options.mountOnly) return;
      configurationView = nextView;
      paneConfiguration.querySelectorAll('[data-configuration-section]').forEach((button) => { button.classList.remove('active'); button.setAttribute('aria-selected', 'false'); });
      paneConfiguration.querySelectorAll('[data-configuration-view]').forEach((button) => {
        const selected = button.dataset.configurationView === nextView;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-selected', String(selected));
      });
      paneConfiguration.querySelectorAll('[data-configuration-pane]').forEach((viewPane) => { viewPane.hidden = viewPane.dataset.configurationPane !== nextView; });
      if (nextView === 'custom_fields') renderCustomFields();
      if (nextView === 'terminology' && !paneTerminology.dataset.terminologyMounted) {
        paneTerminology.dataset.terminologyMounted = '1';
        renderTerminologySettings();
      }
      if (nextView === 'projects') {
        const host = paneConfiguration.querySelector('[data-configuration-pane="projects"]');
        if (window.FirstMateCrmSettings?.mount) window.FirstMateCrmSettings.mount(host, { orgId:currentOrgId(), branchId:currentBranchId(), showToast, fixedView:'projects', views:['projects'], routeSub:'configuration' });
        else host.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_ffe4aada26b473","Project configuration failed to load.") ?? "Project configuration failed to load.")}</div>`;
      }
      if (nextView === 'celebrations') {
        const host = paneConfiguration.querySelector('[data-configuration-pane="celebrations"]');
        if (window.FirstMateCrmSettings?.mount) window.FirstMateCrmSettings.mount(host, { orgId:currentOrgId(), branchId:currentBranchId(), showToast, fixedView:'misc', views:['misc'], routeSub:'configuration' });
        else host.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_f3f0eff9948a2f","Celebration configuration failed to load.") ?? "Celebration configuration failed to load.")}</div>`;
      }
      if (nextView === 'insights') {
        const host = paneConfiguration.querySelector('[data-configuration-pane="insights"]');
        if (host.dataset.insightsMounted !== '1') {
          host.dataset.insightsMounted = '1';
          if (window.FirstMateInsights?.mountSettings) {
            window.FirstMateInsights.mountSettings(host, { orgId:currentOrgId(), branchId:currentBranchId() });
          } else {
            host.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_2665fd40acaa87","Insights settings failed to load.") ?? "Insights settings failed to load.")}</div>`;
          }
        }
      }
      if (nextView === 'apps') {
        const host = paneConfiguration.querySelector('[data-configuration-pane="apps"]');
        if (host && host.dataset.appsMounted !== '1') { host.dataset.appsMounted = '1'; renderConfigurationApps(host); }
      }
      scheduleSettingsSubtabsSync();
    }

    function renderContactsSettings(){
      if (!paneContacts || paneContacts.dataset.contactsMounted === '1') return;
      if (!window.FirstMateContactsSettings?.mount) {
        paneContacts.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_c4d1f243ee3e79","Contacts settings failed to load.") ?? "Contacts settings failed to load.")}</div>`;
        return;
      }
      window.FirstMateContactsSettings.mount(paneContacts, {
        orgId: currentOrgId(),
        branchId: currentBranchId(),
        showToast
      });
    }

    function renderAutomationsSettings(){
      if (!paneAutomations || paneAutomations.dataset.automationsMounted === '1') return;
      if (!window.FirstMateAutomationsSettings?.mount) {
        paneAutomations.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_27b2d1395677a6","Automation settings failed to load.") ?? "Automation settings failed to load.")}</div>`;
        return;
      }
      window.FirstMateAutomationsSettings.mount(paneAutomations, {
        orgId: currentOrgId(),
        branchId: currentBranchId(),
        showToast
      });
    }

    function renderEquipmentSettings(){
      if (!paneEquipment || paneEquipment.dataset.equipmentMounted === '1') return;
      if (!window.FirstMateEquipmentSettings?.mount) {
        paneEquipment.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_6442436a311e15","Equipment settings failed to load.") ?? "Equipment settings failed to load.")}</div>`;
        return;
      }
      paneEquipment.dataset.equipmentMounted = '1';
      window.FirstMateEquipmentSettings.mount(paneEquipment, {
        orgId: currentOrgId(),
        branchId: currentBranchId(),
        showToast
      });
    }

    // Settings › Communications: the pages behind the gear in Communications (comms/settings.js), in this page.
    async function renderCommsSettings(){
      const at = readSettingsRoute();
      await hostKitSettings('comms', paneComms, () => window.Portal.CommunicationsUI.settings(), (globalThis.PlatformLanguage?.text("settings","m_7ece649be9adf9","Communications settings failed to load.") ?? "Communications settings failed to load."));
      // A link to the texting registration opens it once: reading the page again must not open it again.
      if (at.workflow !== '10dlc') return;
      writeSettingsRoute({ sub:'comms', settingsView:'texts', settingsEntity:'', workflow:'', workflow_step:'' }, { source:'sms-registration-opened' });
      if (embeddedSettings) embeddedRoute.workflow = '';
      kitFrames.get('comms')?.press('register');
    }

    // Settings › AI Agents (GP-649). The company assistant cannot be turned off: a company limits what it may do and see.
    // "About your company" is what the company says about itself; the server keeps a short summary of it for the
    // assistant's prompt (assistant/personalization.ts), so the full text can be long.
    const AI_ABOUT_MAX = 50000;
    // Agents that share the company assistant's own settings (assistant/agent/definition.ts): never their own cards.
    const AI_COMPANY_ASSISTANT_FACETS = new Set(['assistant', 'notification_assistant', 'terminology_assistant']);
    function ensureAssistantSettingsStyle(){
      if (document.getElementById('fm-ai-settings-style')) return;
      const style = document.createElement('style');
      style.id = 'fm-ai-settings-style';
      style.textContent = `
        #csPaneAssistant .fm-ai{display:grid;gap:16px;max-width:920px;color:var(--fm-text,#101828);font-family:inherit;box-sizing:border-box}
        #csPaneAssistant .fm-ai *{box-sizing:border-box}
        #csPaneAssistant .fm-ai+.fm-ai{margin-top:16px}
        #csPaneAssistant .fm-ai-hero{display:flex;align-items:flex-start;gap:14px;padding:2px 0 4px}
        #csPaneAssistant .fm-ai-hero-icon{width:44px;height:44px;flex:none;display:grid;place-items:center;border-radius:12px;background:var(--fm-brand-soft,rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025));font-size:18px}
        #csPaneAssistant .fm-ai-hero h3{margin:0;font-size:20px;line-height:1.3;font-weight:700;color:var(--fm-text,#101828)}
        #csPaneAssistant .fm-ai-hero p{margin:4px 0 0;max-width:640px;font-size:13px;line-height:1.55;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-section{border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);overflow:hidden;min-width:0}
        #csPaneAssistant .fm-ai-head{display:flex;align-items:flex-start;gap:12px;padding:16px 18px 14px}
        #csPaneAssistant .fm-ai-head>i{width:32px;height:32px;flex:none;display:grid;place-items:center;border-radius:9px;background:var(--fm-surface-2,#f2f4f7);color:var(--fm-text-2,#475467);font-size:14px}
        #csPaneAssistant .fm-ai-head h4{margin:0;font-size:14px;line-height:1.4;font-weight:700;color:var(--fm-text,#101828)}
        #csPaneAssistant .fm-ai-head p{margin:2px 0 0;font-size:12.5px;line-height:1.5;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-body{display:grid;gap:12px;padding:0 18px 18px}
        #csPaneAssistant .fm-ai-field{display:grid;gap:6px;min-width:0}
        #csPaneAssistant .fm-ai-field>span{font-size:12px;font-weight:600;color:var(--fm-text-2,#344054)}
        #csPaneAssistant .fm-ai input[type=text],#csPaneAssistant .fm-ai textarea{width:100%;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px;line-height:1.5;padding:9px 12px;outline:none;transition:border-color .15s ease,box-shadow .15s ease}
        #csPaneAssistant .fm-ai input[type=text]{height:40px;max-width:380px}
        #csPaneAssistant .fm-ai textarea{resize:vertical;min-height:96px}
        #csPaneAssistant .fm-ai textarea[data-assistant-field=custom_instructions]{min-height:200px}
        #csPaneAssistant .fm-ai input[type=text]:focus,#csPaneAssistant .fm-ai textarea:focus{border-color:rgba(var(--primary-rgb,217,48,37),.55);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
        #csPaneAssistant .fm-ai textarea[readonly]{background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467)}
        #csPaneAssistant .fm-ai-count{font-size:11.5px;color:var(--fm-text-3,#667085);text-align:right;font-variant-numeric:tabular-nums}
        #csPaneAssistant .fm-ai-rows{border-top:1px solid var(--fm-border,#e4e7ec)}
        #csPaneAssistant .fm-ai-row{display:flex;align-items:center;gap:14px;margin:0;padding:13px 18px;cursor:pointer}
        #csPaneAssistant .fm-ai-row+.fm-ai-row{border-top:1px solid var(--fm-border,#eaecf0)}
        #csPaneAssistant .fm-ai-row:hover{background:var(--fm-hover,#f9fafb)}
        #csPaneAssistant .fm-ai-row>i{width:18px;flex:none;text-align:center;color:var(--fm-text-3,#98a2b3);font-size:14px}
        #csPaneAssistant .fm-ai-row-copy{flex:1;min-width:0;display:grid;gap:2px;overflow-wrap:anywhere}
        #csPaneAssistant .fm-ai-row-copy strong{font-size:13px;line-height:1.4;font-weight:600;color:var(--fm-text,#101828)}
        #csPaneAssistant .fm-ai-row-copy small{font-size:12px;line-height:1.45;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-switch{appearance:none;-webkit-appearance:none;position:relative;flex:none;width:40px;height:22px;margin:0;border:0;border-radius:999px;background:var(--fm-border-strong,#d0d5dd);cursor:pointer;transition:background .15s ease}
        #csPaneAssistant .fm-ai-switch:before{content:'';position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.25);transition:transform .15s ease}
        #csPaneAssistant .fm-ai-switch:checked{background:var(--primary,#d93025)}
        #csPaneAssistant .fm-ai-switch:checked:before{transform:translateX(18px)}
        #csPaneAssistant .fm-ai-switch:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:3px}
        #csPaneAssistant .fm-ai-savebar{position:sticky;bottom:0;z-index:2;display:flex;align-items:center;justify-content:flex-end;gap:12px;padding:12px 0 2px;background:linear-gradient(to bottom,transparent,var(--fm-surface,#fff) 35%)}
        #csPaneAssistant .fm-ai-status{font-size:12px;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-status.is-error{color:var(--fm-danger,#b42318)}
        #csPaneAssistant .fm-ai-status:empty{display:none}
        #csPaneAssistant .fm-ai-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:8px 16px;border-radius:10px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
        #csPaneAssistant .fm-ai-btn:hover{background:var(--fm-hover,#f9fafb)}
        #csPaneAssistant .fm-ai-btn.primary{border-color:transparent;background:var(--primary,#d93025);color:var(--on-primary,#fff)}
        #csPaneAssistant .fm-ai-btn.primary:hover{filter:brightness(.96)}
        #csPaneAssistant .fm-ai-btn:disabled{opacity:.5;cursor:default;filter:none}
        #csPaneAssistant .fm-ai-btn:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
        #csPaneAssistant .fm-ai-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
        #csPaneAssistant .fm-ai-memory{display:flex;align-items:center;gap:8px}
        #csPaneAssistant .fm-ai-memory input[type=text]{flex:1;min-width:0;max-width:none}
        #csPaneAssistant .fm-ai-empty{margin:0;font-size:12.5px;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-agent{display:grid;gap:10px;padding:14px 18px}
        #csPaneAssistant .fm-ai-agent+.fm-ai-agent{border-top:1px solid var(--fm-border,#eaecf0)}
        #csPaneAssistant .fm-ai-agent-top{display:flex;align-items:center;gap:12px}
        #csPaneAssistant .fm-ai-agent-top .fm-ai-row-copy{cursor:default}
        #csPaneAssistant .fm-ai-agent input[type=text]{max-width:none}
        #csPaneAssistant .fm-ai-agent textarea{min-height:64px}
        #csPaneAssistant .fm-ai-loading{padding:18px;font-size:13px;color:var(--fm-text-3,#667085)}
        #csPaneAssistant .fm-ai-error{padding:18px;font-size:13px;font-weight:600;color:var(--fm-danger,#b42318)}
        @media(max-width:640px){#csPaneAssistant .fm-ai-hero-icon{width:36px;height:36px;font-size:15px}#csPaneAssistant .fm-ai-hero h3{font-size:18px}#csPaneAssistant .fm-ai-head{padding:14px 14px 12px}#csPaneAssistant .fm-ai-body{padding:0 14px 14px}#csPaneAssistant .fm-ai-row{padding:12px 14px}#csPaneAssistant .fm-ai-agent{padding:12px 14px}#csPaneAssistant .fm-ai input[type=text]{max-width:none}#csPaneAssistant .fm-ai-savebar .fm-ai-btn{flex:1}}
      `;
      document.head.appendChild(style);
    }
    const aiSection = (icon, title, hint, body, extra = '') => `<section class="fm-ai-section" ${extra}><div class="fm-ai-head"><i class="fas ${icon}" aria-hidden="true"></i><div><h4>${title}</h4>${hint ? `<p>${hint}</p>` : ''}</div></div>${body}</section>`;
    const aiSwitchRow = (attr, icon, label, hint, checked) => `
      <label class="fm-ai-row">
        ${icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : ''}
        <span class="fm-ai-row-copy"><strong>${escapeHtml(label)}</strong>${hint ? `<small>${escapeHtml(hint)}</small>` : ''}</span>
        <input type="checkbox" role="switch" class="fm-ai-switch" ${attr} ${checked ? 'checked' : ''} aria-label="${escapeHtml(label)}">
      </label>`;
    const aiCount = (value) => `${Number(String(value || '').length).toLocaleString()} / ${AI_ABOUT_MAX.toLocaleString()}`;

    async function renderAssistantSettings(){
      if (!paneAssistant) return;
      ensureAssistantSettingsStyle();
      try {
        if (await window.FirstMatePlatformBilling?.setup(paneAssistant, {orgId:currentOrgId(),canView:canPlatformBilling,capabilityKeys:['apps.assistant'],onReady:renderAssistantSettings})) return;
      } catch (error) {
        paneAssistant.innerHTML = `<div class="cs-note">${escapeHtml(error?.message || 'Could not load subscription setup.')}</div>`;
        return;
      }
      if (!window.AssistantAPI) {
        paneAssistant.innerHTML = `<div class="fm-ai-error">${(globalThis.PlatformLanguage?.htmlText("settings","m_509d484132439c","Assistant settings failed to load.") ?? "Assistant settings failed to load.")}</div>`;
        return;
      }
      if (!canCompany) {
        paneAssistant.innerHTML = '<div class="fm-ai" data-assistant-personal></div>';
        renderAssistantPersonalization(paneAssistant.querySelector('[data-assistant-personal]'));
        return;
      }
      paneAssistant.innerHTML = `<div class="fm-ai-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_0637168da6416c","Loading assistant settings...") ?? "Loading assistant settings...")}</div>`;
      window.AssistantAPI.settings.load(currentOrgId()).then((result) => {
        const s = result.settings || {};
        const scope = s.data_scope || {};
        paneAssistant.innerHTML = `
          <div class="fm-ai" data-assistant-company>
            <div class="fm-ai-hero">
              <span class="fm-ai-hero-icon"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></span>
              <div>
                <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_90443542c7b175","AI Assistant") ?? "AI Assistant")}</h3>
                <p>${(globalThis.PlatformLanguage?.htmlText("settings","m_eb8484b9cb0a31","The assistant in the top bar is always there for your team: it answers questions, sets things up and gets work done. What it sees and does follows the permissions of the person using it, within the limits you set here.") ?? "The assistant in the top bar is always there for your team: it answers questions, sets things up and gets work done. What it sees and does follows the permissions of the person using it, within the limits you set here.")}</p>
              </div>
            </div>
            ${aiSection('fa-id-badge', `${(globalThis.PlatformLanguage?.htmlText("settings","m_8cf345002184e5","Name") ?? "Name")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_fb0daa881646fa","What your team calls the assistant.") ?? "What your team calls the assistant.")}`, `<div class="fm-ai-body"><label class="fm-ai-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_809927621a5934","Assistant name") ?? "Assistant name")}</span><input type="text" data-assistant-field="assistant_name" value="${escapeHtml(s.assistant_name || '')}" maxlength="80"></label></div>`)}
            ${aiSection('fa-building', `${(globalThis.PlatformLanguage?.htmlText("settings","m_ba07c64e0b34c5","About your company") ?? "About your company")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_b6e0df7132f8b7","Tell the assistant about your business: what you do, where you work, who your customers are and what matters to you. It keeps this in mind when it helps your team.") ?? "Tell the assistant about your business: what you do, where you work, who your customers are and what matters to you. It keeps this in mind when it helps your team.")}`, `<div class="fm-ai-body"><textarea data-assistant-field="custom_instructions" rows="9" maxlength="${AI_ABOUT_MAX}" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_ba07c64e0b34c5","About your company") ?? "About your company")}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_75fed668d02531","For example: We are a family-owned roofing company in Austin, Texas. We do residential replacements and storm repairs, and we care about clean job sites and fast follow-ups.") ?? "For example: We are a family-owned roofing company in Austin, Texas. We do residential replacements and storm repairs, and we care about clean job sites and fast follow-ups.")}">${escapeHtml(s.custom_instructions || '')}</textarea><div class="fm-ai-count" data-assistant-count>${aiCount(s.custom_instructions)}</div></div>`)}
            ${aiSection('fa-bolt', `${(globalThis.PlatformLanguage?.htmlText("settings","m_bda1d0ed0e9469","What it can do") ?? "What it can do")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_1df121aabb23c0","Turn off anything the assistant should not do for your company. It can always answer questions and help with setup.") ?? "Turn off anything the assistant should not do for your company. It can always answer questions and help with setup.")}`, `<div class="fm-ai-rows">
              ${aiSwitchRow('data-assistant-key="allow_actions"', 'fa-list-check', (globalThis.PlatformLanguage?.text("settings","m_e2b78d5640bd1b","Take actions") ?? "Take actions"), (globalThis.PlatformLanguage?.text("settings","m_e4e3a9645b8bfc","Create and complete to-dos, move pipeline stages, schedule project events and run automations.") ?? "Create and complete to-dos, move pipeline stages, schedule project events and run automations."), s.allow_actions !== false)}
              ${aiSwitchRow('data-assistant-key="allow_notes"', 'fa-note-sticky', (globalThis.PlatformLanguage?.text("settings","m_4c784a7f6abe71","Post project notes") ?? "Post project notes"), (globalThis.PlatformLanguage?.text("settings","m_7564007a784867","Write internal notes on projects when asked.") ?? "Write internal notes on projects when asked."), s.allow_notes !== false)}
              ${aiSwitchRow('data-assistant-key="allow_messaging"', 'fa-paper-plane', (globalThis.PlatformLanguage?.text("settings","m_d496c8565dbd28","Send customer messages") ?? "Send customer messages"), (globalThis.PlatformLanguage?.text("settings","m_2b19db68e152ca","Send texts and emails to customers, always confirmed in the chat first. Also needs the Assistant Customer Messaging feature in Developer Settings.") ?? "Send texts and emails to customers, always confirmed in the chat first. Also needs the Assistant Customer Messaging feature in Developer Settings."), s.allow_messaging === true)}
            </div>`)}
            ${aiSection('fa-eye', `${(globalThis.PlatformLanguage?.htmlText("settings","m_a4de02818ea054","What it can see") ?? "What it can see")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_160e44730df5ce","Limit the data it can read. Each person still sees only what their own permissions allow.") ?? "Limit the data it can read. Each person still sees only what their own permissions allow.")}`, `<div class="fm-ai-rows">
              ${aiSwitchRow('data-assistant-key="scope.projects"', 'fa-folder-open', (globalThis.PlatformLanguage?.text("settings","m_19156e80fc8a6e","Projects") ?? "Projects"), (globalThis.PlatformLanguage?.text("settings","m_da7bc4f7c3f1bd","Project details, stages and contacts on projects.") ?? "Project details, stages and contacts on projects."), scope.projects !== false)}
              ${aiSwitchRow('data-assistant-key="scope.contacts"', 'fa-address-book', (globalThis.PlatformLanguage?.text("settings","m_6fe082da60f3b0","Contacts") ?? "Contacts"), (globalThis.PlatformLanguage?.text("settings","m_44a20511ecc14b","Customer and contact search.") ?? "Customer and contact search."), scope.contacts !== false)}
              ${aiSwitchRow('data-assistant-key="scope.stats"', 'fa-chart-line', (globalThis.PlatformLanguage?.text("settings","m_bd451534def6c4","Stats") ?? "Stats"), (globalThis.PlatformLanguage?.text("settings","m_d3da48b5a73f5b","Business metrics and reports.") ?? "Business metrics and reports."), scope.stats !== false)}
              ${aiSwitchRow('data-assistant-key="scope.documents"', 'fa-file-lines', (globalThis.PlatformLanguage?.text("settings","m_5d7c7ad6033624","Documents") ?? "Documents"), (globalThis.PlatformLanguage?.text("settings","m_b33ed12aec4935","Proposals, invoices, contracts and reports.") ?? "Proposals, invoices, contracts and reports."), scope.documents !== false)}
              ${aiSwitchRow('data-assistant-key="scope.schedule"', 'fa-calendar-days', (globalThis.PlatformLanguage?.text("settings","m_fc05a804bd034c","Schedule") ?? "Schedule"), (globalThis.PlatformLanguage?.text("settings","m_195c78100def7d","Calendar and project events.") ?? "Calendar and project events."), scope.schedule !== false)}
              ${aiSwitchRow('data-assistant-key="scope.activity"', 'fa-clock-rotate-left', (globalThis.PlatformLanguage?.text("settings","m_42bd6990fd0088","Activity feed") ?? "Activity feed"), (globalThis.PlatformLanguage?.text("settings","m_e959f4698dab86","Recent activity across the platform.") ?? "Recent activity across the platform."), scope.activity !== false)}
            </div>`)}
            <span class="fm-ai-status is-error" data-assistant-status role="status"></span>
            <div class="fm-ai-savebar" data-settings-savebar>
              <button type="button" class="fm-ai-btn primary" data-assistant-save disabled>${(globalThis.PlatformLanguage?.htmlText("settings","m_1d368860f0287e","Save changes") ?? "Save changes")}</button>
            </div>
          </div>
          <div class="fm-ai" data-assistant-global></div>
          <div class="fm-ai" data-assistant-personal></div>
          <div class="fm-ai" data-agents-list></div>
        `;
        renderAssistantGlobal(paneAssistant.querySelector('[data-assistant-global]'));
        renderAssistantPersonalization(paneAssistant.querySelector('[data-assistant-personal]'));
        renderOtherAgents(paneAssistant.querySelector('[data-agents-list]'));
        const company = paneAssistant.querySelector('[data-assistant-company]');
        const readSettings = () => {
          const value = (key) => company.querySelector(`[data-assistant-key="${key}"]`)?.checked === true;
          return {
            ...s,
            assistant_name: company.querySelector('[data-assistant-field="assistant_name"]')?.value || '',
            custom_instructions: company.querySelector('[data-assistant-field="custom_instructions"]')?.value || '',
            allow_actions: value('allow_actions'),
            allow_notes: value('allow_notes'),
            allow_messaging: value('allow_messaging'),
            data_scope: {
              projects: value('scope.projects'),
              contacts: value('scope.contacts'),
              stats: value('scope.stats'),
              documents: value('scope.documents'),
              schedule: value('scope.schedule'),
              activity: value('scope.activity')
            }
          };
        };
        const saveButton = company.querySelector('[data-assistant-save]');
        const status = company.querySelector('[data-assistant-status]');
        // Settings autosave (settings-pages) clicks this hidden button after each change; it is enabled only when
        // something changed, so a pause without edits saves nothing.
        let saved = JSON.stringify(readSettings());
        const refreshDirty = () => { saveButton.disabled = JSON.stringify(readSettings()) === saved; };
        company.addEventListener('input', (event) => {
          if (event.target?.matches?.('[data-assistant-field="custom_instructions"]')) {
            const count = company.querySelector('[data-assistant-count]');
            if (count) count.textContent = aiCount(event.target.value);
          }
          refreshDirty();
        });
        company.addEventListener('change', refreshDirty);
        saveButton?.addEventListener('click', async () => {
          saveButton.disabled = true;
          const next = readSettings();
          try {
            await window.AssistantAPI.settings.save(currentOrgId(), next);
            saved = JSON.stringify(next);
            status.textContent = '';
            showToast?.((globalThis.PlatformLanguage?.text("settings","m_e59808b0fead4d","Assistant settings saved") ?? "Assistant settings saved"));
          } catch (error) {
            status.textContent = error?.message || 'Save failed.';
          }
          refreshDirty();
        });
      }).catch((error) => {
        paneAssistant.innerHTML = `<div class="fm-ai-error">${escapeHtml(error?.message || 'Assistant settings failed to load.')}</div>`;
      });
    }

    // Platform-wide instructions apply in every company; only a platform administrator sees or edits them here.
    async function renderAssistantGlobal(host){
      if (!host) return;
      try {
        const result = await window.AssistantAPI.globalInstructions.load(currentOrgId());
        if (!result.can_edit) { host.remove(); return; }
        host.innerHTML = aiSection('fa-globe', `${(globalThis.PlatformLanguage?.htmlText("settings","m_8bad1d5a384a61","Platform-wide instructions") ?? "Platform-wide instructions")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_2f4bc4981e8118","These apply to the assistant in every company. Only platform administrators see and edit them.") ?? "These apply to the assistant in every company. Only platform administrators see and edit them.")}`, `<div class="fm-ai-body"><textarea data-global-instructions rows="4" maxlength="8000">${escapeHtml(result.instructions || '')}</textarea><div class="fm-ai-actions"><button type="button" class="fm-ai-btn primary" data-global-save>${(globalThis.PlatformLanguage?.htmlText("settings","m_384a9ef1063a0c","Save platform instructions") ?? "Save platform instructions")}</button><span class="fm-ai-status" data-global-status role="status"></span></div></div>`);
        host.querySelector('[data-global-save]')?.addEventListener('click', async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await window.AssistantAPI.globalInstructions.save(currentOrgId(), host.querySelector('[data-global-instructions]').value);
            host.querySelector('[data-global-status]').textContent = (globalThis.PlatformLanguage?.text("settings","m_47bbabb50774cf","Saved.") ?? "Saved.");
          } catch (error) { host.querySelector('[data-global-status]').textContent = error?.message || 'Save failed.'; }
          finally { button.disabled = false; }
        });
      } catch { host.remove(); }
    }

    async function renderAssistantPersonalization(host){
      if (!host) return;
      host.innerHTML = `<div class="fm-ai-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_15fa0ce01cb4c7","Loading your assistant preferences...") ?? "Loading your assistant preferences...")}</div>`;
      try {
        const [profileResult, memoryResult] = await Promise.all([
          window.AssistantAPI.profile.load(currentOrgId()),
          window.AssistantAPI.memories.list(currentOrgId())
        ]);
        const profile = profileResult.profile || {};
        const memories = Array.isArray(memoryResult.memories) ? memoryResult.memories : [];
        host.innerHTML = `
          ${aiSection('fa-user', `${(globalThis.PlatformLanguage?.htmlText("settings","m_4c585cecbe1b17","Your preferences") ?? "Your preferences")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_4fc71f77544788","How the assistant should work with you. These apply only to your own conversations.") ?? "How the assistant should work with you. These apply only to your own conversations.")}`, `<div class="fm-ai-body"><textarea data-user-instructions rows="4" maxlength="4000" aria-label="${(globalThis.PlatformLanguage?.htmlText("settings","m_4c585cecbe1b17","Your preferences") ?? "Your preferences")}" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_3d144e21ed6149","For example: Keep answers short and show money in whole dollars.") ?? "For example: Keep answers short and show money in whole dollars.")}">${escapeHtml(profile.instructions || '')}</textarea></div><div class="fm-ai-rows">${aiSwitchRow('data-memory-enabled', 'fa-brain', (globalThis.PlatformLanguage?.text("settings","m_32a4501990e20e","Use saved memories") ?? "Use saved memories"), (globalThis.PlatformLanguage?.text("settings","m_11ea1bdf3aef78","Bring what the assistant remembers about you into your conversations.") ?? "Bring what the assistant remembers about you into your conversations."), profile.memory_enabled !== false)}</div><div class="fm-ai-body" style="padding-top:14px" data-settings-savebar><div class="fm-ai-actions"><button type="button" class="fm-ai-btn primary" data-profile-save>${(globalThis.PlatformLanguage?.htmlText("settings","m_5fba4c5fcd5a8e","Save my preferences") ?? "Save my preferences")}</button><span class="fm-ai-status" data-profile-status role="status"></span></div></div>`)}
          ${aiSection('fa-bookmark', `${(globalThis.PlatformLanguage?.htmlText("settings","m_eb56489e082fd9","Saved memories") ?? "Saved memories")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_46f9598265937b","You control what the assistant remembers about you. Turning memory off keeps entries stored but leaves them out of conversations.") ?? "You control what the assistant remembers about you. Turning memory off keeps entries stored but leaves them out of conversations.")}`, `<div class="fm-ai-body"><div data-memory-list style="display:grid;gap:8px">${memories.length ? memories.map((m) => `<div class="fm-ai-memory"><input type="text" data-memory-text="${escapeHtml(m.id)}" value="${escapeHtml(m.content)}" maxlength="500"><button type="button" class="fm-ai-btn" data-memory-update="${escapeHtml(m.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_5bab3e72de1ebf","Save") ?? "Save")}</button><button type="button" class="fm-ai-btn" data-memory-delete="${escapeHtml(m.id)}">${(globalThis.PlatformLanguage?.htmlText("settings","m_4fc60207629a44","Delete") ?? "Delete")}</button></div>`).join('') : `<p class="fm-ai-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_06d02b720eb265","No saved memories.") ?? "No saved memories.")}</p>`}</div><div class="fm-ai-memory"><input type="text" data-memory-new maxlength="500" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_0a3f7a80f1c622","Add a memory") ?? "Add a memory")}"><button type="button" class="fm-ai-btn" data-memory-add>${(globalThis.PlatformLanguage?.htmlText("settings","m_c807a71e1c06f5","Add") ?? "Add")}</button>${memories.length ? `<button type="button" class="fm-ai-btn" data-memory-clear>${(globalThis.PlatformLanguage?.htmlText("settings","m_df4c9025f9cc03","Clear all") ?? "Clear all")}</button>` : ''}</div><span class="fm-ai-status" data-memory-status role="status"></span></div>`)}`;
        host.querySelector('[data-profile-save]')?.addEventListener('click', async () => {
          const status = host.querySelector('[data-profile-status]');
          try { await window.AssistantAPI.profile.save(currentOrgId(), { instructions:host.querySelector('[data-user-instructions]').value, memory_enabled:host.querySelector('[data-memory-enabled]').checked }); status.textContent = (globalThis.PlatformLanguage?.text("settings","m_47bbabb50774cf","Saved.") ?? "Saved."); }
          catch (error) { status.textContent = error?.message || 'Save failed.'; }
        });
        host.querySelector('[data-memory-add]')?.addEventListener('click', async () => {
          const status = host.querySelector('[data-memory-status]');
          try { await window.AssistantAPI.memories.add(currentOrgId(), host.querySelector('[data-memory-new]').value); renderAssistantPersonalization(host); }
          catch (error) { status.textContent = error?.message || 'Could not save memory.'; }
        });
        host.querySelectorAll('[data-memory-update]').forEach((button) => button.addEventListener('click', async () => {
          const id = button.dataset.memoryUpdate;
          try { await window.AssistantAPI.memories.update(currentOrgId(), id, host.querySelector(`[data-memory-text="${id}"]`).value); renderAssistantPersonalization(host); }
          catch (error) { host.querySelector('[data-memory-status]').textContent = error?.message || 'Could not update memory.'; }
        }));
        host.querySelectorAll('[data-memory-delete]').forEach((button) => button.addEventListener('click', async () => {
          try { await window.AssistantAPI.memories.remove(currentOrgId(), button.dataset.memoryDelete); renderAssistantPersonalization(host); }
          catch (error) { host.querySelector('[data-memory-status]').textContent = error?.message || 'Could not delete memory.'; }
        }));
        host.querySelector('[data-memory-clear]')?.addEventListener('click', async () => {
          if (!await window.confirm((globalThis.PlatformLanguage?.text("settings","m_6c1b290f1ddee9","Delete all your saved assistant memories?") ?? "Delete all your saved assistant memories?"))) return;
          try { await window.AssistantAPI.memories.clear(currentOrgId()); renderAssistantPersonalization(host); }
          catch (error) { host.querySelector('[data-memory-status]').textContent = error?.message || 'Could not clear memories.'; }
        });
      } catch (error) { host.innerHTML = `<div class="fm-ai-error">${escapeHtml(error?.message || 'Your assistant preferences could not be loaded.')}</div>`; }
    }

    // Cards for every OTHER registered agent (stats, scope, comms, live chat,
    // ...) from the centralized agent framework — common-core settings only;
    // deep settings stay in each agent's own tab where one exists. The company
    // assistant and the focused entry points that share its settings are above.
    function renderOtherAgents(host){
      if (!host || !window.AgentsAPI) return;
      const AGENT_META = {
        insights: null, // customer controls live in Configuration → Insights; prompt details remain developer-owned
        comms: { hint:'Full settings (sending, scheduling, auto-reply) live in the Communications tab.' },
        live_chat: { hint:'Knowledge, tone, and tool settings live in the Live Chat tab.' },
        stats: { hint:'Answers stats questions and edits dashboards from the Stats tab.' },
        scope: { hint:'The Automations agent in Company Settings → Automations.' }
      };
      window.AgentsAPI.catalog(currentOrgId()).then((result) => {
        const agents = (Array.isArray(result.agents) ? result.agents : []).filter((agent) => AGENT_META[agent.id] !== null && !AI_COMPANY_ASSISTANT_FACETS.has(agent.id));
        if (!agents.length) { host.remove(); return; }
        host.innerHTML = aiSection('fa-robot', `${(globalThis.PlatformLanguage?.htmlText("settings","m_5bd16b6a71b083","Other AI agents") ?? "Other AI agents")}`, `${(globalThis.PlatformLanguage?.htmlText("settings","m_1a7e1869146b70","Agents that work inside specific apps. Turn one off, rename it or give it instructions for your company. Their own settings stay in their apps.") ?? "Agents that work inside specific apps. Turn one off, rename it or give it instructions for your company. Their own settings stay in their apps.")}`, `<div class="fm-ai-rows" style="border-top:1px solid var(--fm-border,#e4e7ec)">${agents.map((agent) => {
          const settings = agent.settings || {};
          const meta = AGENT_META[agent.id] || {};
          return `
            <div class="fm-ai-agent" data-agent-card="${escapeHtml(agent.id)}">
              <label class="fm-ai-agent-top">
                <span class="fm-ai-row-copy"><strong>${escapeHtml(agent.title)}</strong><small>${escapeHtml(agent.description || '')}</small></span>
                <input type="checkbox" role="switch" class="fm-ai-switch" data-agent-enabled ${settings.enabled !== false ? 'checked' : ''} aria-label="${escapeHtml(agent.title)}">
              </label>
              <label class="fm-ai-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_8cf345002184e5","Name") ?? "Name")}</span><input type="text" data-agent-name value="${escapeHtml(settings.display_name || agent.title)}" maxlength="80"></label>
              <label class="fm-ai-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_5b09ffb455fa80","Instructions") ?? "Instructions")}</span><textarea data-agent-instructions rows="2" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_960f70cf4ed64a","Company instructions for this agent...") ?? "Company instructions for this agent...")}">${escapeHtml(settings.custom_instructions || '')}</textarea></label>
              ${meta.hint ? `<small class="fm-ai-empty">${escapeHtml(meta.hint)}</small>` : ''}
              <div class="fm-ai-actions"><button type="button" class="fm-ai-btn" data-agent-save>${(globalThis.PlatformLanguage?.htmlText("settings","m_5bab3e72de1ebf","Save") ?? "Save")}</button><span class="fm-ai-status" data-agent-status role="status"></span></div>
            </div>
          `;
        }).join('')}</div>`);
        host.querySelectorAll('[data-agent-card]').forEach((card) => {
          card.querySelector('[data-agent-save]')?.addEventListener('click', async (event) => {
            const agentId = card.getAttribute('data-agent-card');
            const status = card.querySelector('[data-agent-status]');
            const button = event.currentTarget;
            button.disabled = true;
            if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
            try {
              const existing = agents.find((agent) => agent.id === agentId)?.settings || {};
              await window.AgentsAPI.settings.save(currentOrgId(), agentId, {
                ...existing,
                enabled: card.querySelector('[data-agent-enabled]')?.checked !== false,
                display_name: card.querySelector('[data-agent-name]')?.value || '',
                custom_instructions: card.querySelector('[data-agent-instructions]')?.value || ''
              });
              if (status) status.textContent = (globalThis.PlatformLanguage?.text("settings","m_47bbabb50774cf","Saved.") ?? "Saved.");
              showToast?.((globalThis.PlatformLanguage?.text("settings","m_d6b49c985a4b01","Agent settings saved") ?? "Agent settings saved"));
            } catch (error) {
              if (status) status.textContent = error?.message || 'Save failed.';
            } finally {
              button.disabled = false;
              setTimeout(() => { if (status) status.textContent = ''; }, 4000);
            }
          });
        });
      }).catch(() => {
        host.remove();
      });
    }

    // Settings › Automations: the Automations app (apps/automations/app.js), mounted once; it waits until first opened.
    let automationsAppHandle = null;
    async function renderAutomationsApp(){
      const host = panel.querySelector('#csPaneAutomationsApp');
      if (!host || (automationsAppHandle && host.firstElementChild)) return;
      automationsAppHandle = {};
      try {
        const library = window.FirstMateAutomations?.mount ? window.FirstMateAutomations : await (window.FirstMateEmbeddableApps?.need ? window.FirstMateEmbeddableApps.need('FirstMateAutomations') : null);
        if (!library?.mount) throw new Error((globalThis.PlatformLanguage?.text("settings","automations_app_unavailable","Automations could not be loaded.") ?? "Automations could not be loaded."));
        automationsAppHandle = library.mount(host, { orgId:currentOrgId(), branchId:currentBranchId(), toast:(message, ok) => showToast(message, '', ok !== false) });
      } catch (error) {
        automationsAppHandle = null;
        host.innerHTML = `<div class="cs-note">${escapeHtml(error?.message || '')}</div>`;
      }
    }
    // Settings › Material calculations: its Operations settings sub-tabs, mounted once into the page (materials/settings.js).
    let materialsSettingsHandle = null;
    function renderMaterialsSettings(){
      const host = panel.querySelector('#csPaneMaterials');
      if (!host) return;
      if (materialsSettingsHandle && host.firstElementChild) { materialsSettingsHandle.refit?.(); return; }
      materialsSettingsHandle = window.FirstMateMaterialsSettings?.mountInline?.(host, { orgId:() => currentOrgId(), toast:typeof showToast === 'function' ? showToast : undefined }) || null;
      if (!materialsSettingsHandle) host.innerHTML = `<div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","materials_settings_unavailable","Materials settings are unavailable.") ?? "Materials settings are unavailable.")}</div>`;
    }
    async function renderFeedSettings(){
      if (!paneFeed || paneFeed.dataset.feedMounted === '1') return;
      paneFeed.dataset.feedMounted = '1';
      try {
        if (!window.FirstMateFeedSettings?.mount) {
          paneFeed.textContent = 'Loading Feed settings…';
          if (!window.firstMateFeedSettingsLoading) {
            window.firstMateFeedSettingsLoading = new Promise((resolve, reject) => {
              const script = document.createElement('script');
              script.src = '/libraries/apps/settings/feed.js?v=20261011-feed-settings-ui-v2';
              script.onload = () => window.FirstMateFeedSettings?.mount ? resolve() : reject(new Error('Feed settings component unavailable.'));
              script.onerror = () => { script.remove(); reject(new Error('Could not load Feed settings.')); };
              document.head.appendChild(script);
            }).catch(error => { window.firstMateFeedSettingsLoading = null; throw error; });
          }
          await window.firstMateFeedSettingsLoading;
        }
        await window.FirstMateFeedSettings.mount(paneFeed, {orgId:currentOrgId()});
      } catch (error) {
        delete paneFeed.dataset.feedMounted;
        paneFeed.replaceChildren();
        const message = document.createElement('p');
        message.textContent = error?.message || 'Could not load Feed settings.';
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'cs-btn'; retry.textContent = 'Retry';
        retry.onclick = () => void renderFeedSettings();
        paneFeed.append(message, retry);
      }
    }

    function renderChannelsSettings(){
      if (!paneChannels || paneChannels.dataset.channelsMounted === '1') return;
      if (!window.FirstMateChannelsSettings?.mount) {
        paneChannels.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_b756c17d5cd088","Channels settings failed to load.") ?? "Channels settings failed to load.")}</div>`;
        return;
      }
      paneChannels.dataset.channelsMounted = '1';
      window.FirstMateChannelsSettings.mount(paneChannels, {
        orgId: currentOrgId(),
        branchId: currentBranchId(),
        showToast
      });
    }

    function renderCustomFields(){
      if (!paneCustomFields || paneCustomFields.dataset.customFieldsMounted === '1') return;
      paneCustomFields.dataset.customFieldsMounted = '1';
      if (!window.FirstMateCustomFields?.mountSettings) {
        paneCustomFields.innerHTML = `<div style="padding:24px;color:#b42318;font-weight:850">${(globalThis.PlatformLanguage?.htmlText("settings","m_363893ab04d742","Custom field settings failed to load.") ?? "Custom field settings failed to load.")}</div>`;
        return;
      }
      window.FirstMateCustomFields.mountSettings(paneCustomFields, {
        orgId:currentOrgId(),
        branchId:currentBranchId(),
        source:'company_settings'
      });
    }

    // Payroll's own settings (apps/settings/payroll.js), the same pages as behind its gear; its three places are listed
    // on the left like any other category's.
    let payrollSettings = null;
    function renderPayrollSettings(){
      const showPage = () => { const at = readSettingsRoute().settingsView, page = at && panePayroll.querySelector(`[data-pay-section="${CSS.escape(at)}"]`); if (page && page.getAttribute('aria-checked') !== 'true') page.click(); };
      if (!panePayroll) return;
      if (payrollSettings && panePayroll.firstElementChild) { showPage(); return; }
      panePayroll.dataset.settingsAutosave = 'off';
      window.FirstMatePayrollCore?.ensureStyles?.();
      const host = document.createElement('div');
      host.className = 'pp fmp-settings';
      panePayroll.replaceChildren(host);
      payrollSettings = window.FirstMatePayrollSettings?.mount(host, { orgId:currentOrgId(), branchId:currentBranchId(), embedded:true, routed:false, showToast }) || null;
      // A page of it has an address like any other category's.
      host.addEventListener('click', (event) => { const page = event.target.closest('[data-pay-section]')?.dataset.paySection; if (page && !window.Portal?.navigation?.applying) writeSettingsRoute({ sub:'payroll', settingsView:page, settingsEntity:'' }, { history:'push', source:'payroll-settings-view', ownedKeys:['settingsView', 'settingsEntity'] }); });
      if (!payrollSettings) panePayroll.innerHTML = `<div style="padding:24px" role="alert">${escapeHtml(settingsText('payroll_failed', 'Payroll settings failed to load.'))}</div>`;
      else showPage();
      scheduleSettingsSubtabsSync();
    }

    // Lead Import (GP-588): the branch's lead inbox and the lead services (connections.js mountLeadSources). Its layout
    // rules in connections.js key on data-cs-tab=lead_import and #liPanelEmail.
    async function renderLeadImport(){
      const leadPane = paneLeadImport;
      if (!leadPane) return;
      leadPane._leadSourcesController?.destroy();
      const orgId = String(window.__APP?.userOrgId || '').trim();
      const branchId = String(window.Portal?.branchModules?.currentBranchId?.() || window.__APP?.userBranchId || 'default').trim() || 'default';
      const flags = leadImportFlagState();
      if (!orgId || !window.EmailAPI?.leadImport) {
        leadPane.innerHTML = `<div class="li-muted">${(globalThis.PlatformLanguage?.htmlText("settings","m_7bd18b4fc6179c","Lead import settings are unavailable.") ?? "Lead import settings are unavailable.")}</div>`;
        return;
      }
      let leadSettings = null;
      leadPane.innerHTML = '<div class="li-panel active" id="liPanelEmail"></div>';
      const panelEmail = $('#liPanelEmail', leadPane);

      const loadLeadSettings = async () => {
        if(!flags.email){leadSettings={enabled:false};return leadSettings;}
        leadSettings = (await window.EmailAPI.leadImport.get(orgId, branchId))?.settings || {};
        return leadSettings;
      };
      const saveLeadSettings = async (patch) => {
        const result = await window.EmailAPI.leadImport.patch(orgId, branchId, patch || {});
        leadSettings = { ...(leadSettings || {}), ...(result?.settings || {}) };
        renderAll();
        return leadSettings;
      };
      const feedbackButton = (button, html, delay = 1200) => {
        if (!button) return;
        const previous = button.dataset.defaultHtml || button.innerHTML;
        button.innerHTML = html;
        button.classList.add('li-inline-feedback');
        button.disabled = false;
        window.setTimeout(() => {
          button.innerHTML = previous;
          button.classList.remove('li-inline-feedback');
        }, delay);
      };
      let leadSourcesController=null;
      const renderEmail = () => {
        leadSourcesController?.destroy();
        if (!panelEmail) return;
        const email = leadSettings?.inbound_email || 'Unavailable';
        panelEmail.innerHTML = `
          <div class="cs-row" ${flags.email ? '' : 'hidden'}>
            <div class="cs-lbl">${(globalThis.PlatformLanguage?.htmlText("settings","m_e75166ba736127","Unique Lead Inbox") ?? "Unique Lead Inbox")} <span class="fm-ui-help" tabindex="0" role="button" aria-label="About the unique lead inbox" data-fm-tooltip="${escapeHtml(globalThis.PlatformLanguage?.text("settings","m_b7c6e6fdcb1dc0","Give this unique inbox to lead providers. Any provider email sent here is imported as a new lead for this branch.") ?? "Give this unique inbox to lead providers. Any provider email sent here is imported as a new lead for this branch.")}">i</span></div>
            <div class="li-emailCopyBox">
                <div class="li-emailText" id="liInboundEmail">${String(escapeHtml(email))}</div>
                <button class="li-copyIcon" id="liCopyEmail" type="button" aria-label="Copy lead inbox email" data-fm-tooltip="Copy lead inbox email"><i class="fas fa-copy"></i></button>
            </div>
            <div class="li-actions">
              <button class="cs-btn ghost" id="liRefresh" type="button"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4f524800833039"," Refresh") ?? " Refresh")}</button>
              <button class="cs-btn ghost" id="liRegenerate" type="button"><i class="fas fa-arrows-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_b9d6199d2904c0"," Regenerate") ?? " Regenerate")}</button>
            </div>
            <div class="li-muted" id="liStatus">${String(leadSettings?.enabled === false ? 'Email lead import is disabled.' : '')}</div>
          </div>
          <div data-lead-sources-panel></div>
        `;
        const sourceHost=panelEmail.querySelector('[data-lead-sources-panel]');
        (async()=>{if(!window.FirstMateConnections)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/libraries/apps/settings/connections.js?v=20261227-gp744b';script.onload=resolve;script.onerror=reject;document.head.append(script);});if(sourceHost.isConnected){leadSourcesController=await window.FirstMateConnections.mountLeadSources(sourceHost,{orgId,branchId,inboxElement:panelEmail.querySelector('.cs-row')});if(!sourceHost.isConnected)leadSourcesController.destroy();else leadPane._leadSourcesController=leadSourcesController;}})().catch(error=>{sourceHost.textContent=error.message;});
        $('#liCopyEmail', panelEmail)?.addEventListener('click', async () => {
          const button = $('#liCopyEmail', panelEmail);
          try {
            await navigator.clipboard.writeText(String(leadSettings?.inbound_email || ''));
            feedbackButton(button, '<i class="fas fa-check"></i>', 1000);
          } catch(e) {
            feedbackButton(button, '<i class="fas fa-triangle-exclamation"></i>', 1200);
          }
        });
        $('#liRefresh', panelEmail)?.addEventListener('click', async () => {
          try { await loadLeadSettings(); renderAll(); showToast((globalThis.PlatformLanguage?.text("settings","m_1c5bcbffd3fe03","Reloaded") ?? "Reloaded"), (globalThis.PlatformLanguage?.text("settings","m_46c9931fb48944","Lead import settings refreshed.") ?? "Lead import settings refreshed."), true); }
          catch(e) { showToast((globalThis.PlatformLanguage?.text("settings","m_7e55f5dd31b9fd","Reload failed") ?? "Reload failed"), e?.message || 'Could not refresh lead settings.', false); }
        });
        $('#liRegenerate', panelEmail)?.addEventListener('click', async () => {
          if (!(await (window.PlatformUI?.confirm?.((globalThis.PlatformLanguage?.text("settings","m_cba87b285ef433","Regenerate this branch lead inbox? Existing lead providers will need the new address.") ?? "Regenerate this branch lead inbox? Existing lead providers will need the new address."), { title: (globalThis.PlatformLanguage?.text("settings","m_d5baeda9bd8bce","Regenerate inbox") ?? "Regenerate inbox"), okLabel: 'Regenerate' }) || Promise.resolve(confirm((globalThis.PlatformLanguage?.text("settings","m_cba87b285ef433","Regenerate this branch lead inbox? Existing lead providers will need the new address.") ?? "Regenerate this branch lead inbox? Existing lead providers will need the new address.")))))) return;
          try {
            await saveLeadSettings({ regenerate: true });
            showToast((globalThis.PlatformLanguage?.text("settings","m_6a171239c315c1","Updated") ?? "Updated"), (globalThis.PlatformLanguage?.text("settings","m_cf0ffc9a814e69","Lead inbox regenerated.") ?? "Lead inbox regenerated."), true);
          } catch(e) {
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), e?.message || 'Could not regenerate lead inbox.', false);
          }
        });
      };
      const renderAll = () => renderEmail();
      try {
        await loadLeadSettings();
        renderAll();
      } catch(e) {
        panelEmail.innerHTML = `<div class="li-muted">${escapeHtml(e?.message || 'Could not load lead import settings.')}</div>`;
      }
    }

    // **** Company pane ----
    if (canCompany && paneCompany) {
      paneCompany.innerHTML = `
        <div class="company-settings">
          <header class="company-settings-head">
            <div class="company-settings-title">
              <h3>${(globalThis.PlatformLanguage?.htmlText("settings","m_ef5b1440dd1a80","Company information") ?? "Company information")}</h3>
            </div>
            <div class="cs-actions">
              <button class="cs-btn primary" id="csSave"><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_13fcb6ceae139c"," Save") ?? " Save")}</button>
            </div>
          </header>
          <div class="cs-note" id="csStatus" role="status"></div>
          <div class="company-settings-grid without-report-preview">
            <div class="company-settings-left">
            <section class="company-settings-card company-info-card">
              <div class="company-settings-card-body">
                <div class="company-info-grid">
                  <label class="cs-field company-contact-name"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_e17c4838e115e8","Company name") ?? "Company name")}</span><input id="csName" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c23a205ed97c61","Your company name") ?? "Your company name")}"></label>
                  <label class="cs-field company-contact-email"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_4d7b96eb4bf8b4","Company email") ?? "Company email")}</span><input id="csCompanyEmail" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_4665fb43c24164","billing@company.com") ?? "billing@company.com")}" inputmode="email" autocomplete="email"></label>
                  <label class="cs-field company-contact-phone" for="csCompanyPhone"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_674849f6668e86","Company phone") ?? "Company phone")}</span><input id="csCompanyPhone" inputmode="tel" autocomplete="tel"></label>
${String(window.PlatformAPI?.appFlags?.has?.('firstmeasure', 'report_localization') ? `
                  <div class="company-localization-grid wide">
                <label class="cs-field"><span>${escapeHtml(window.PlatformLanguage.text('settings','company_language_label','Company language'))}</span><select id="csReportLanguage">${languageOptions(state.report_preferences?.report_language || window.PlatformLanguage?.companyContext?.().locale)}</select></label>
                <label class="cs-field"><span>${(globalThis.PlatformLanguage?.htmlText("settings","m_ae873abaa56707","Measurements") ?? "Measurements")}</span><select id="csMeasurementSystem"><option value="imperial">${(globalThis.PlatformLanguage?.htmlText("settings","m_455c24bfeb9092","Imperial (feet and squares)") ?? "Imperial (feet and squares)")}</option><option value="metric">${(globalThis.PlatformLanguage?.htmlText("settings","m_ef3e6a234d5a73","Metric (metres and square metres)") ?? "Metric (metres and square metres)")}</option></select></label>
                  </div>` : '')}
${String(companyBusinessAddress ? `                  <div class="cs-field wide">
                    <span>${(globalThis.PlatformLanguage?.htmlText("settings","m_6e9ebf535758d8","Business address") ?? "Business address")}</span>
                    <div class="address">
                      <input class="wide" id="csCompanyAddress1" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_ac137f394a3447","Street address") ?? "Street address")}" autocomplete="address-line1">
                      <input class="wide" id="csCompanyAddress2" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_c549239597ab7a","Suite, unit, etc. (optional)") ?? "Suite, unit, etc. (optional)")}" autocomplete="address-line2">
                      <input id="csCompanyCity" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_38e1463e6f0488","City") ?? "City")}" autocomplete="address-level2">
                      <input id="csCompanyState" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_841a63c7373720","State / region") ?? "State / region")}" autocomplete="address-level1">
                      <input id="csCompanyPostalCode" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_3e2f364a929ac7","Postal code") ?? "Postal code")}" autocomplete="postal-code">
                      <input id="csCompanyCountry" placeholder="${(globalThis.PlatformLanguage?.htmlText("settings","m_a9a13ce3e2d181","Country") ?? "Country")}" autocomplete="country" maxlength="2">
                    </div>
                    <div class="cs-note">${(globalThis.PlatformLanguage?.htmlText("settings","m_bbe1447b5d3e67","Used to prefill domain registration and 10DLC business verification.") ?? "Used to prefill domain registration and 10DLC business verification.")}</div>
                  </div>` : '')}
                </div>
              </div>
            </section>

            <div class="company-brand-heading">${(globalThis.PlatformLanguage?.htmlText("settings","branding_title","Branding") ?? "Branding")}</div>
            ${window.PlatformBrandKit.markup({ prefix:'cs', extendedPalette, advancedLogos, showFonts:companyFontsEnabled })}
            </div>
          </div>
        </div>
      `;
    }
    // **** Reports pane ----
    if (canReports && paneReports) {
      paneReports.innerHTML = `${canReportDefaults ? `
        <div class="rp-subtabs" role="tablist" aria-label="${escapeHtml(settingsText("rp_subtabs", "Report settings"))}" style="display:flex;gap:6px;margin:0 0 12px">
          <button type="button" class="cs-btn" role="tab" data-rp-subtab="report" aria-selected="true">${escapeHtml(settingsText("rp_subtab_report_settings", "Report settings"))}</button>
          <button type="button" class="cs-btn ghost" role="tab" data-rp-subtab="defaults" aria-selected="false">${escapeHtml(settingsText("rp_subtab_defaults", "Default materials and labor"))}</button>
        </div>
        <div data-rp-subpane="defaults" hidden></div>` : ''}
        <div class="rp-wrap rp-layout" data-rp-subpane="report">
          <div class="rp-card">
            <header class="rp-head">
              <h3 class="rp-h">${(globalThis.PlatformLanguage?.htmlText("settings","rp_title_report_settings","Report Settings") ?? "Report Settings")} <span class="fm-ui-help" tabindex="0" role="img" aria-label="${escapeHtml(settingsText("fm_report_settings_future_only", "Changing report settings only applies to future measurement reports. It does not change reports that have already been ordered."))}" data-fm-tooltip="${escapeHtml(settingsText("fm_report_settings_future_only", "Changing report settings only applies to future measurement reports. It does not change reports that have already been ordered."))}">?</span></h3>
              <div class="cs-actions">
                <button class="cs-btn ghost" id="rpReset"><i class="fas fa-rotate-left"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_f915937425dda7"," Reset") ?? " Reset")}</button>
                <button class="cs-btn primary" id="rpSave"><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_13fcb6ceae139c"," Save") ?? " Save")}</button>
              </div>
            </header>
            <div class="cs-note" id="rpStatus"></div>
            <div class="rp-sections" id="rpToggles"></div>
          </div>
          <aside class="rp-preview" id="rpPreview" aria-label="${escapeHtml(settingsText("fm_report_preview", "Report preview"))}"></aside>
        </div>
      `;
      // Default materials and labor from a measurement report: its own script, loaded the first time its tab is opened.
      let defaultsRequested = false;
      const defaultsPane = paneReports.querySelector('[data-rp-subpane="defaults"]');
      const openDefaults = () => {
        if (defaultsRequested || !defaultsPane) return;
        defaultsRequested = true;
        const start = () => window.FirstMateMeasurementDefaults.mount(defaultsPane, { orgId:() => currentOrgId(), toast:typeof showToast === 'function' ? showToast : null });
        if (window.FirstMateMeasurementDefaults) { start(); return; }
        defaultsPane.textContent = settingsText("rp_defaults_loading", "Loading default materials and labor…");
        const base = document.querySelector('script[src*="apps/settings/company.js"]')?.src || `${location.origin}/libraries/apps/settings/company.js`;
        const script = document.createElement('script');
        script.src = new URL('./measurement-defaults.js?v=20261128-gp310', base).href;
        script.onload = start;
        script.onerror = () => { defaultsRequested = false; defaultsPane.textContent = settingsText("rp_defaults_failed", "Default materials and labor could not load."); };
        document.head.append(script);
      };
      paneReports.querySelectorAll('[data-rp-subtab]').forEach((button) => button.addEventListener('click', () => {
        const which = button.dataset.rpSubtab;
        paneReports.querySelectorAll('[data-rp-subtab]').forEach((tab) => { const on = tab === button; tab.setAttribute('aria-selected', on ? 'true' : 'false'); tab.classList.toggle('ghost', !on); });
        paneReports.querySelectorAll('[data-rp-subpane]').forEach((pane) => { pane.hidden = pane.dataset.rpSubpane !== which; pane.style.display = pane.hidden ? 'none' : ''; });
        if (which === 'defaults') openDefaults();
      }));
    }
    // **** Billing pane ----
    if (canBilling && paneBilling) {
      (canPlatformBilling ? billingPane.querySelector('[data-billing-legacy]') : paneBilling).innerHTML = `
        <div class="bl-wrap">
          <div class="bl-card" style="margin-bottom:16px;">
            <div class="bl-row" style="align-items:center;">
              <div class="bl-left">
                <span class="bl-pill"><i class="fas fa-ruler-combined"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_f406e9348b023b"," Measurement credit") ?? " Measurement credit")}</span>
                <span class="cs-note credits-sub-target" style="margin:0;">${(globalThis.PlatformLanguage?.htmlText("settings","m_0f620c04296518","Available balance for measurement orders.") ?? "Available balance for measurement orders.")}</span>
              </div>
              <div class="bl-ctrl" style="gap:14px;">
                <div class="credits-value" style="font-size:28px; line-height:1;"><span class="credits-val-target">-</span></div>
                <button class="cs-btn primary" type="button" data-buy-credits="settings_billing"><i class="fas fa-credit-card"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_99595f2dbe1f82"," Add Credit") ?? " Add Credit")}</button>
              </div>
            </div>
          </div>
          <div class="bl-grid">
            <!-- LEFT: existing controls -->
            <div class="bl-card">
              <h3 class="bl-h">${(globalThis.PlatformLanguage?.htmlText("settings","m_d18853df3ac9a2","Auto Top-Up") ?? "Auto Top-Up")}</h3>
              <div class="bl-sub" id="blSubCopy">${(globalThis.PlatformLanguage?.htmlText("settings","m_8110adde8a99f5","Use the card on file to keep your account funded automatically.") ?? "Use the card on file to keep your account funded automatically.")}</div>
              <div class="bl-toggleLine">
                <div class="bl-left">
                  <span class="bl-pill"><i class="fas fa-bolt"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_3c82ce40c8ef79"," Auto top-up") ?? " Auto top-up")}</span>
                  <span class="cs-note" id="blEnabledNote" style="margin:0;">${(globalThis.PlatformLanguage?.htmlText("settings","m_273e689aeb0785","Off") ?? "Off")}</span>
                </div>
                <button class="bl-switch" id="blEnableToggle" type="button">
                  <span class="dot"></span>
                  <span id="blEnableText">${(globalThis.PlatformLanguage?.htmlText("settings","m_378b5cb886ce9e","Disabled") ?? "Disabled")}</span>
                </button>
              </div>
              <div class="bl-divider"></div>
              <div id="blControls">
                <div class="cs-note" id="blMinimumNote" style="margin:0 0 12px 0;">${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_1fdb99fa4f7bbb_currency",`
                  Minimum auto top-up values are ${v0}.
                `,{v0}) ?? `
                  Minimum auto top-up values are ${v0}.
                `)(window.PlatformCommerce.credit(BILL_MIN))}</div>
                <div class="bl-row">
                  <div class="bl-left">
                    <span class="bl-pill"><i class="fas fa-arrow-down"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_cc2003d4e4237c"," Top up when below") ?? " Top up when below")}</span>
                    <span class="cs-note" style="margin:0;">${((v1) => globalThis.PlatformLanguage?.htmlText("settings","m_071c9a0b381c08_currency",`Minimum ${v1}`,{v1}) ?? `Minimum ${v1}`)(window.PlatformCommerce.credit(BILL_MIN))}</span>
                  </div>
                  <div class="bl-ctrl">
                    <button class="bl-stepBtn" id="blThMinus" type="button"><i class="fas fa-minus"></i></button>
                    <div class="bl-moneyWrap">
                      <span class="usd">${window.PlatformCommerce.current().credit_display==='credits'?'credits':window.PlatformCommerce.current().currency}</span>
                      <input class="cs-in bl-money" id="blThreshold" inputmode="numeric" placeholder="${String(BILL_MIN)}">
                    </div>
                    <button class="bl-stepBtn" id="blThPlus" type="button"><i class="fas fa-plus"></i></button>
                  </div>
                </div>
                <div class="bl-row">
                  <div class="bl-left">
                    <span class="bl-pill"><i class="fas fa-cart-plus"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_56c6c9cbb10acb"," Auto top-up amount") ?? " Auto top-up amount")}</span>
                    <span class="cs-note" style="margin:0;">${((v3) => globalThis.PlatformLanguage?.htmlText("settings","m_5d2d756d517aa8_currency",`Minimum ${v3}`,{v3}) ?? `Minimum ${v3}` )(window.PlatformCommerce.credit(BILL_MIN))}</span>
                  </div>
                  <div class="bl-ctrl">
                    <button class="bl-stepBtn" id="blAmtMinus" type="button"><i class="fas fa-minus"></i></button>
                    <div class="bl-moneyWrap">
                      <span class="usd">${window.PlatformCommerce.current().credit_display==='credits'?'credits':window.PlatformCommerce.current().currency}</span>
                      <input class="cs-in bl-money" id="blTopup" inputmode="numeric" placeholder="${String(BILL_MIN)}">
                    </div>
                    <button class="bl-stepBtn" id="blAmtPlus" type="button"><i class="fas fa-plus"></i></button>
                  </div>
                </div>
                <div class="bl-summary" id="blSummary"></div>
              </div>
              <div class="bl-divider"></div>
              <div class="bl-row">
                <div class="bl-left">
                  <span class="bl-pill"><i class="fas fa-credit-card"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_97ab161f87a9af"," Payment method") ?? " Payment method")}</span>
                  <span class="cs-note" id="blCardNote" style="margin:0;">${(globalThis.PlatformLanguage?.htmlText("settings","m_c5b498e80d4065","Not set") ?? "Not set")}</span>
                </div>
                <div class="bl-ctrl">
                  <button class="cs-btn ghost" id="blUpdateCard" type="button"><i class="fas fa-credit-card"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_b728516578bffb"," Add card") ?? " Add card")}</button>
                </div>
              </div>
              <div class="cs-actions" style="margin-top:14px;">
                <button class="cs-btn primary" id="blSave"><i class="fas fa-save"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_13fcb6ceae139c"," Save") ?? " Save")}</button>
                <button class="cs-btn ghost" id="blReload"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_99dd7eb1fa4719"," Reload") ?? " Reload")}</button>
              </div>
              <div class="cs-note" id="blStatus"></div>
            </div>
            <!-- RIGHT: billing history -->
            <div class="bh-card">
              <div class="bh-top">
                <div>
                  <div class="bh-h">${(globalThis.PlatformLanguage?.htmlText("settings","m_fdacf3f09dfad1","Billing history") ?? "Billing history")}</div>
                  <div class="bh-sub">${(globalThis.PlatformLanguage?.htmlText("settings","m_56202be1224399","Recent billing + top-up events for this organization.") ?? "Recent billing + top-up events for this organization.")}</div>
                </div>
                <button class="cs-btn ghost bh-btn" id="bhReload" type="button"><i class="fas fa-rotate"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_99dd7eb1fa4719"," Reload") ?? " Reload")}</button>
              </div>
              <div class="bh-list" id="bhList">
                <div class="bh-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf106559e52254","Loading...") ?? "Loading...")}</div>
              </div>
              <div class="cs-note" id="bhStatus" style="margin-top:10px;"></div>
            </div>
          </div>
          <!-- Monthly Statement -->
          <div class="ms-card" id="msCard">
            <div class="ms-top">
              <div>
                <div class="ms-h"><i class="fas fa-file-invoice-dollar"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_4f82a9467aef26"," Monthly Statement") ?? " Monthly Statement")}</div>
                <div class="ms-sub">${(globalThis.PlatformLanguage?.htmlText("settings","m_33b376cea5c707","Monthly billing ledger with payments, orders, credits, and refunds.") ?? "Monthly billing ledger with payments, orders, credits, and refunds.")}</div>
              </div>
              <div class="ms-nav">
                <button class="ms-navBtn" id="msPrev" type="button"><i class="fas fa-chevron-left"></i></button>
                <span class="ms-monthLabel" id="msMonthLabel">-</span>
                <button class="ms-navBtn" id="msNext" type="button"><i class="fas fa-chevron-right"></i></button>
              </div>
            </div>
            <div class="ms-summary" id="msSummary">
              <div class="ms-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf106559e52254","Loading...") ?? "Loading...")}</div>
            </div>
            <div class="ms-actions" id="msActions" style="display:none;">
              <button class="cs-btn ghost" id="msViewDetail" type="button"><i class="fas fa-list"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_96bf392a9114ac"," View Details") ?? " View Details")}</button>
              <button class="cs-btn ghost" id="msExportCsv" type="button"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9c51f57f58f776"," Export CSV") ?? " Export CSV")}</button>
            </div>
          </div>
        </div>
      `;
    }
    // The FirstMeasure workspace has one scroll owner: its history list.
    if (canBilling && !canPlatformBilling && paneBilling) {
      (billingRoot || paneBilling).classList.add('fm-credit-fit');
      panel.classList.add('cs-credit-fit');
      injectCSS('billing_viewport_fit', `
        #csPaneBilling.fm-credit-fit.active{height:100%;min-height:0;overflow:hidden}
        #csPaneBilling.fm-credit-fit.active{display:flex;flex-direction:column}
        #csPaneBilling.fm-credit-fit>[data-billing-view-pane]{flex:1;min-height:0}
        #csPaneBilling.fm-credit-fit>[data-billing-view-pane="storage"]{overflow:auto}
        #csPaneBilling.fm-credit-fit .bl-wrap{height:100%;max-width:none;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:12px;min-height:0}
        #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card{margin:0!important;padding:10px 14px}
        #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card .bl-row{margin:0}
        #csPaneBilling.fm-credit-fit .bl-grid{min-height:0;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:12px}
        #csPaneBilling.fm-credit-fit .bh-card{display:flex;flex-direction:column;min-height:0;margin:0;padding:12px}
        #csPaneBilling.fm-credit-fit .bh-list{flex:1;min-height:0;max-height:none;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;margin-top:8px}
        #csPaneBilling.fm-credit-fit .bh-top{flex-shrink:0}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card{padding:12px;min-width:0}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-row{flex-wrap:wrap;gap:8px;margin-top:8px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-row>.bl-left{flex:1 1 200px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-row>.bl-ctrl{flex:0 0 auto;margin-left:auto}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-left{gap:4px;min-width:0}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-pill{padding:0;border:0;background:none;border-radius:0}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-ctrl{flex-wrap:nowrap;gap:4px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-money{width:76px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-stepBtn{padding:8px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-divider{margin:9px 0}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .bl-toggleLine{padding:8px;margin-top:8px}
        #csPaneBilling.fm-credit-fit .bl-grid>.bl-card .cs-btn{padding:8px 10px}
        #csPaneBilling.fm-credit-fit .ms-card{margin:0;padding:10px 12px;min-width:0}
        #csPaneBilling.fm-credit-fit .ms-sub{display:none}
        #csPaneBilling.fm-credit-fit .ms-top{gap:6px}
        #csPaneBilling.fm-credit-fit .ms-summary{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;margin-top:8px}
        #csPaneBilling.fm-credit-fit .ms-stat{min-width:0;padding:7px;border-radius:6px}
        #csPaneBilling.fm-credit-fit .ms-statLabel{font-size:9px;letter-spacing:0}
        #csPaneBilling.fm-credit-fit .ms-statVal{font-size:17px;margin-top:3px}
        #csPaneBilling.fm-credit-fit .ms-actions{margin-top:7px;gap:8px}
        #csPaneBilling.fm-credit-fit .ms-actions .cs-btn{padding:6px 10px;min-height:30px}
        #csPaneBilling.fm-credit-fit .fm-credit-settings{display:none}
        #csPaneBilling.fm-credit-fit dialog{width:min(600px,calc(100% - 24px));max-height:90dvh;overflow:auto;border:1px solid #d0d5dd;border-radius:12px;padding:18px;color:inherit}
        #csPaneBilling.fm-credit-fit dialog::backdrop{background:#10182888}
        #csPaneBilling.fm-credit-fit dialog>.bl-card{border:0;box-shadow:none;padding:0;margin-top:12px}
        @media(max-width:1100px),(max-height:730px){
          #csPaneBilling.fm-credit-fit .bl-grid{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);gap:8px}
          #csPaneBilling.fm-credit-fit .bl-grid>.bl-card{display:none}
          #csPaneBilling.fm-credit-fit .fm-credit-settings{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px}
          #csPaneBilling.fm-credit-fit .bl-wrap{gap:8px}
          #csPaneBilling.fm-credit-fit .bh-sub{display:none}
        }
        @media(max-width:600px){
          #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card{padding:8px}
          #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card .bl-row{display:flex;flex-wrap:nowrap;gap:8px}
          #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card .bl-left{display:none}
          #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card .bl-ctrl{display:flex;width:100%;justify-content:space-between;align-items:center}
          #csPaneBilling.fm-credit-fit .bl-wrap>.bl-card .credits-value:before{content:none}
          #csPaneBilling.fm-credit-fit .ms-summary{grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;margin-top:6px}
          #csPaneBilling.fm-credit-fit .ms-stat{padding:5px}
          #csPaneBilling.fm-credit-fit .ms-statVal{font-size:15px}
          #csPaneBilling.fm-credit-fit .ms-h{font-size:13px}
          #csPaneBilling.fm-credit-fit .ms-monthLabel{font-size:12px;min-width:110px}
          #csPaneBilling.fm-credit-fit .ms-navBtn{padding:6px}
          #csPaneBilling.fm-credit-fit .bh-card{padding:8px}
          #csPaneBilling.fm-credit-fit .bh-top .bh-btn{width:auto;min-height:30px;padding:5px 8px}
        }
      `);
      const grid=paneBilling.querySelector('.bl-grid');
      const summary=document.createElement('div');summary.className='fm-credit-settings';
      summary.innerHTML=`<span data-credit-topup-summary>${(globalThis.PlatformLanguage?.htmlText("settings","m_8f492e9d154d37","Credit auto top-up") ?? "Credit auto top-up")}</span><button type="button" class="cs-btn ghost" data-credit-settings>${(globalThis.PlatformLanguage?.htmlText("settings","m_0e74f1bca1ead4","Manage") ?? "Manage")}</button>`;
      grid.prepend(summary);
      summary.querySelector('button').onclick=()=>{
        const card=grid.querySelector('.bl-card');if(!card)return;
        const dialog=document.createElement('dialog');dialog.setAttribute('aria-label',(globalThis.PlatformLanguage?.text("settings","m_8f492e9d154d37","Credit auto top-up") ?? "Credit auto top-up"));
        dialog.setAttribute('data-settings-autosave','off');
        dialog.innerHTML=`<button type="button" class="cs-btn ghost" data-close>${(globalThis.PlatformLanguage?.htmlText("settings","m_8cb6b086a0e69c","Done") ?? "Done")}</button>`;
        paneBilling.appendChild(dialog);dialog.appendChild(card);
        dialog.querySelector('[data-close]').onclick=()=>dialog.close();
        dialog.addEventListener('close',()=>{grid.insertBefore(card,grid.querySelector('.bh-card'));dialog.remove();updateCreditFitSummary();},{once:true});
        dialog.showModal();
      };
    }
    function updateCreditFitSummary(){
      const target=paneBilling?.querySelector('[data-credit-topup-summary]');if(!target)return;
      const saved=renderBilling._base;
      target.textContent=saved?.enabled ? settingsText('fm_mobile_auto_topup','Auto top-up: {amount} below {threshold}',{amount:window.PlatformCommerce.credit(saved.amt),threshold:window.PlatformCommerce.credit(saved.th)}) : settingsText('fm_mobile_auto_topup_off','Credit auto top-up: Off');
    }
    let lastSidebarLogoKey = null;
    let lastPreviewLogoKey = null;
    function updateSidebarLogoIfNeeded(force){
      const img = document.getElementById('companyLogoImg');
      if (!img) return;
      const key = logoKey(state.logo || DEFAULT_LOGO);
      if (!force && key === lastSidebarLogoKey) return;
      lastSidebarLogoKey = key;
      // persistTheme() already gave the shell this logo; it picks the header-sized, cacheable URL.
      if (window.__applyTheme) return;
      setImgSmart(img, key, { forceBust: force, bustKey: Date.now() });
    }
    function updatePreviewLogoIfNeeded(force){
      const images = [paneCompany, paneReports].filter(Boolean).flatMap((pane) => Array.from(pane.querySelectorAll('[data-company-logo-preview]')));
      if (!images.length) return;
      const customerLogo = logoKey(state.logo);
      if (!customerLogo) {
        images.forEach((img)=>{
          const wrap = img.closest('.logo-stage, .cs-pageLogo');
          if (wrap) wrap.classList.add('default-firstmeasure-logo');
          img.removeAttribute('src');
          img.style.display = 'none';
        });
        lastPreviewLogoKey = 'default-firstmeasure-colorized';
        return;
      }
      const key = customerLogo;
      if (!force && key === lastPreviewLogoKey) return;
      lastPreviewLogoKey = key;
      images.forEach((img)=>{
        const wrap = img.closest('.logo-stage, .cs-pageLogo');
        if (wrap) wrap.classList.remove('default-firstmeasure-logo');
        img.style.display = '';
        setImgSmart(img, key, { forceBust: force, bustKey: Date.now() });
      });
    }
    function renderBrandPalette(){
      if (!paneCompany) return;
      state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
      window.PlatformBrandKit.renderPalette(paneCompany, 'cs', state.palette);
    }
    function renderLogoAppearance(){
      if (!paneCompany) return;
      state.logo_display = normalizeLogoDisplay(state.logo_display);
      window.PlatformBrandKit.renderLogoAppearance(paneCompany, 'cs', state.logo_display);
    }
    function persistTheme(){
      const theme = {
        name: state.name,
        logo: state.logo,
        primary: state.primary,
        secondary: state.secondary
      };
      cacheTheme(theme);
      if (window.__applyTheme) window.__applyTheme(theme);
      else {
        window.__APP = window.__APP || {};
        window.__APP.theme = theme;
        window.Portal = window.Portal || {};
        window.Portal.currentTheme = theme;
        window.dispatchEvent(new CustomEvent('fm:theme:updated', { detail: theme }));
      }
    }
    /* FM-576: the company phone is typed as at signup (libraries/phone-input): a calling-code picker that starts at the
       organization's country, the number in that country's own national format and an example number as the
       placeholder, in place of US-only formatting. */
    let companyPhoneLibrary = null, companyPhoneOptions = null;
    function loadCompanyPhoneScript(path, global){
      if (window[global]) return Promise.resolve(window[global]);
      return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `/libraries/${path}?v=20261118-fm-576`;
        script.onload = () => window[global] ? resolve(window[global]) : reject(new Error(`${path} did not initialize.`));
        script.onerror = () => reject(new Error(`${path} could not be loaded.`));
        document.head.append(script);
      });
    }
    function companyPhoneInputLibrary(){
      companyPhoneLibrary ??= loadCompanyPhoneScript('select-list/select-list.js', 'FirstMateSelectList').catch(() => null)
        .then(() => loadCompanyPhoneScript('phone-input/phone-input.js', 'FirstMatePhoneInput'))
        .catch((error) => { companyPhoneLibrary = null; throw error; });
      return companyPhoneLibrary;
    }
    /** The calling codes signup offers (commerce/signup-options.ts), named in the page's language. */
    function companyPhoneCountryOptions(){
      const params = new URLSearchParams({ lang: window.PlatformLanguage?.context?.().locale || '', locale: navigator.language || '' });
      try { params.set('time_zone', Intl.DateTimeFormat().resolvedOptions().timeZone || ''); } catch (_) {}
      companyPhoneOptions ??= fetch(`/v1/platform/auth/signup-options?${params}`, { credentials:'include', cache:'no-store' })
        .then((response) => response.ok ? response.json() : Promise.reject(new Error('Phone countries unavailable')))
        .catch((error) => { companyPhoneOptions = null; throw error; });
      return companyPhoneOptions;
    }
    function attachCompanyPhone(input){
      if (!input || input.__fmPhoneStart) return;
      input.__fmPhoneStart = Promise.all([companyPhoneInputLibrary(), companyPhoneCountryOptions()]).then(([library, options]) => {
        if (!input.isConnected) return;
        // The organization's country of record, else the country signup would detect.
        const country = String(state.country || options.country || 'US').toUpperCase();
        const offered = options.phone_countries || options.countries || [];
        const own = offered.some((entry) => entry.code === country) ? null : (options.countries || []).find((entry) => entry.code === country);
        const row = document.createElement('div');
        row.className = 'company-phone-row';
        input.replaceWith(row);
        row.append(input);
        input.__fmPhoneCountry = country;
        input.__fmPhone = library.attach({ input, countries: own ? [own, ...offered] : offered, country });
        // After the phone input's own formatting, so the state holds the number as shown.
        input.addEventListener('input', () => { state.company_phone = companyPhoneValue(input); });
      }).catch(() => { input.__fmPhoneStart = null; });
    }
    /** A saved number in the field, shown in its country's format; never over what the person is typing (FM-324). */
    function showCompanyPhone(input, value){
      if (!input || input.getRootNode?.().activeElement === input) return;
      const phone = input.__fmPhone;
      if (!phone?.setValue) { input.value = value; return; }
      if (!String(value).trim().startsWith('+')) phone.setCountry(input.__fmPhoneCountry);
      phone.setValue(value);
    }
    /** The number to save: in the organization's own country, its national format (as its documents print it); in any
        other country, international format, so it reads back as that country. */
    function companyPhoneValue(input){
      const raw = String(input?.value || '').trim(), phone = input?.__fmPhone;
      if (!raw || !phone || raw.startsWith('+') || phone.country() === input.__fmPhoneCountry) return raw;
      try { return window.libphonenumber?.parsePhoneNumberFromString?.(raw, phone.country())?.formatInternational() || phone.e164() || raw; } catch (_) { return raw; }
    }
    function renderCompany({ writeInputs=false, forceLogo=false, publish=true } = {}){
      if (!canCompany) return;
      const csName = $('#csName', paneCompany);
      const csPrimary = $('#csPrimary', paneCompany);
      const csSecondary = $('#csSecondary', paneCompany);
      const csBrandFont = $('#csBrandFont', paneCompany);
      const csPrimaryHex = $('#csPrimaryHex', paneCompany);
      const csSecondaryHex = $('#csSecondaryHex', paneCompany);
      const csCompanyEmail = $('#csCompanyEmail', paneCompany);
      const csCompanyPhone = $('#csCompanyPhone', paneCompany);
      const csCompanyAddress1 = $('#csCompanyAddress1', paneCompany);
      const csCompanyAddress2 = $('#csCompanyAddress2', paneCompany);
      const csCompanyCity = $('#csCompanyCity', paneCompany);
      const csCompanyState = $('#csCompanyState', paneCompany);
      const csCompanyPostalCode = $('#csCompanyPostalCode', paneCompany);
      const csCompanyCountry = $('#csCompanyCountry', paneCompany);
      const csPaletteStrip = $('#csPaletteStrip', paneCompany);
      const csLogoBackground = $('#csLogoBackground', paneCompany);
      const csLogoBackgroundHex = $('#csLogoBackgroundHex', paneCompany);
      const csAlternateLogoFiles = $('#csAlternateLogoFiles', paneCompany);
      const csAlternateLogoList = $('#csAlternateLogoList', paneCompany);
      if (writeInputs){
        const units = $('#csMeasurementSystem', paneCompany), language = $('#csReportLanguage', paneCompany);
        if (units) units.value = state.report_preferences?.measurement_system || window.PlatformLanguage?.companyContext?.().measurement_system || (window.PlatformAPI?.appFlags?.has?.('firstmeasure', 'metric_measurements') ? 'metric' : 'imperial');
        if (language) language.value = state.report_preferences?.report_language || window.PlatformLanguage?.companyContext?.().locale || 'en-US';
        // FM-324: never write over a text field the person is typing in; a load
        // or save that answers late would wipe what they typed since.
        const writeText = (input, value) => { if (input && input.getRootNode?.().activeElement !== input) input.value = value; };
        writeText(csName, state.name);
        if(csPrimary) csPrimary.value = clampHex(state.primary, DEFAULT_PRIMARY);
        if(csSecondary) csSecondary.value = clampHex(state.secondary, DEFAULT_SECONDARY);
        if(csBrandFont) csBrandFont.value = state.font_family || 'Montserrat';
        const title= $('#csTitleFont',paneCompany);
        if(title) title.value=state.title_font || '';
        if(csPrimaryHex) csPrimaryHex.value = clampHex(csPrimary.value, DEFAULT_PRIMARY).slice(1);
        if(csSecondaryHex) csSecondaryHex.value = clampHex(csSecondary.value, DEFAULT_SECONDARY).slice(1);
        writeText(csCompanyEmail, state.company_email || '');
        showCompanyPhone(csCompanyPhone, state.company_phone || '');
        if (state.id) attachCompanyPhone(csCompanyPhone);
        const businessAddress = organizationBusinessAddressFromState();
        writeText(csCompanyAddress1, businessAddress.address1 || '');
        writeText(csCompanyAddress2, businessAddress.address2 || '');
        writeText(csCompanyCity, businessAddress.city || '');
        writeText(csCompanyState, businessAddress.state || '');
        writeText(csCompanyPostalCode, businessAddress.postal_code || '');
        writeText(csCompanyCountry, businessAddress.country || 'US');
      }
      state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
      state.logo_display = normalizeLogoDisplay(state.logo_display);
      renderBrandPalette();
      renderLogoAppearance();
      if (publish) {
        applyCssVars(state.primary, state.secondary);
        persistTheme();
        updateSidebarLogoIfNeeded(forceLogo);
      }
      updatePreviewLogoIfNeeded(forceLogo);
    }
    function renderReports(){
      if (!canReports) return;
      // General report settings first, then what the customer PDF includes as well.
      const REPORT_ORIENTATIONS = [['portrait', settingsText('rp_portrait', 'Portrait')], ['landscape', settingsText('rp_landscape', 'Landscape')]];
      const sections = [
        {
          // FM-401: how new reports write roof pitch, a report preference (not company localization).
          pitch: true,
          title: settingsText('rp_section_units', 'Units'),
          subtitle: settingsText('rp_section_units_sub', 'How new reports write measurements.'),
          items: [
            { key:'pitch_notation', label:settingsText('pitch_notation_label', 'Roof pitch'), tip:settingsText('rp_tip_pitch_notation', 'Rise over a 12 run (6/12), as US roofers write it, or degrees (26.6°), as roofers elsewhere do. Reports already ordered keep theirs.'),
              choices:[['rise_12', settingsText('pitch_notation_rise', 'Rise over 12 (6/12)')], ['degrees', settingsText('pitch_notation_degrees', 'Degrees (26.6°)')]],
              value:() => state.report_preferences?.pitch_notation || defaultReportPitchNotation(state.report_preferences) }
          ]
        },
        {
          title: (globalThis.PlatformLanguage?.text("settings","rp_section_layout","Layout") ?? "Layout"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","rp_section_layout_sub_choice","Portrait or landscape pages for each kind of report, in both the customer and the internal PDF.") ?? "Portrait or landscape pages for each kind of report, in both the customer and the internal PDF."),
          items: [
            { key:'report_orientation', choices:REPORT_ORIENTATIONS, label:(globalThis.PlatformLanguage?.text("settings","rp_layout_roof","Roof reports") ?? "Roof reports"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_layout_roof","Page orientation of roof-only reports.") ?? "Page orientation of roof-only reports.") },
            { key:'exterior_report_orientation', exteriors:true, choices:REPORT_ORIENTATIONS, label:(globalThis.PlatformLanguage?.text("settings","rp_layout_exterior","Full Exterior reports") ?? "Full Exterior reports"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_layout_exterior","Page orientation of Full Exterior reports. Landscape unless you choose portrait.") ?? "Page orientation of Full Exterior reports. Landscape unless you choose portrait.") }
          ]
        },
        {
          exteriors: true,
          title: (globalThis.PlatformLanguage?.text("settings","rp_section_exterior","Exterior report") ?? "Exterior report"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","rp_section_exterior_sub_drawings","Choices for the drawings in Full Exterior reports.") ?? "Choices for the drawings in Full Exterior reports."),
          items: [
            { key:'exterior_dimension_context', label:(globalThis.PlatformLanguage?.text("settings","rp_house_context","House context") ?? "House context"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_exterior_dimension_context","Each wall dimension drawing shows the rest of the house, dimmed, behind the measured face. Off draws the face alone.") ?? "Each wall dimension drawing shows the rest of the house, dimmed, behind the measured face. Off draws the face alone.") }
          ]
        },
        {
          customerStart: true,
          title: (globalThis.PlatformLanguage?.text("settings","m_03779727637975","Cover") ?? "Cover"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","m_9f3adb9d3cb55b","Choose which measurement variables and customer details appear on the cover page.") ?? "Choose which measurement variables and customer details appear on the cover page."),
          items: [
            { key:'cover_show_customer',  label:(globalThis.PlatformLanguage?.text("settings","m_729ae4136f53a3","Customer info") ?? "Customer info"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_customer","Print the customer's name and the property address on the cover.") ?? "Print the customer's name and the property address on the cover.") },
            { key:'cover_show_squares',   label:(globalThis.PlatformLanguage?.text("settings","m_26a6b32c66317b","Total squares") ?? "Total squares"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_squares","Show the total roof area in squares (100 sq ft each). With Waste on, the total includes waste.") ?? "Show the total roof area in squares (100 sq ft each). With Waste on, the total includes waste.") },
            { key:'cover_show_waste',     label:(globalThis.PlatformLanguage?.text("settings","m_c9111123c18496","Waste") ?? "Waste"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_waste","Show the suggested waste percentage and count it in the squares total.") ?? "Show the suggested waste percentage and count it in the squares total.") },
            { key:'cover_show_breakdown', label:(globalThis.PlatformLanguage?.text("settings","m_a6b5da8bcb27c3","Breakdown") ?? "Breakdown"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_breakdown","Show line lengths (eave, ridge, valley and the rest) on the cover.") ?? "Show line lengths (eave, ridge, valley and the rest) on the cover.") },
            { key:'cover_show_pitch',     label:(globalThis.PlatformLanguage?.text("settings","m_e6d66a2503e9d0","Pitch") ?? "Pitch"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_pitch","Show the predominant roof pitch.") ?? "Show the predominant roof pitch.") },
            { key:'cover_show_facets',    label:(globalThis.PlatformLanguage?.text("settings","m_6ee7ce9a8c79e2","Facet count") ?? "Facet count"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_cover_show_facets","Show how many roof facets were measured.") ?? "Show how many roof facets were measured.") }
          ]
        },
        {
          title: (globalThis.PlatformLanguage?.text("settings","m_a6c13e38e7e96e","Pages") ?? "Pages"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","m_2aeb2a60757c0f","Choose the standard report pages included in every future customer PDF.") ?? "Choose the standard report pages included in every future customer PDF."),
          items: [
            { key:'page_top_view',     label:(globalThis.PlatformLanguage?.text("settings","m_e8117eba7f9b47","Top View Page") ?? "Top View Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_top_view","The roof imagery and the top-down roof outline.") ?? "The roof imagery and the top-down roof outline.") },
            { key:'page_3d',           label:(globalThis.PlatformLanguage?.text("settings","m_a9e9bc27c47d0d","3D Page") ?? "3D Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_3d","A 3D model of the roof.") ?? "A 3D model of the roof.") },
            { key:'page_pitch',        label:(globalThis.PlatformLanguage?.text("settings","m_1d44898cb67354","Pitch Page") ?? "Pitch Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_pitch","The roof outline with every facet labeled by pitch.") ?? "The roof outline with every facet labeled by pitch.") },
            { key:'page_area',         label:(globalThis.PlatformLanguage?.text("settings","m_93bdeee9cd7ae9","Area Page") ?? "Area Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_area","The roof outline with every facet labeled by area.") ?? "The roof outline with every facet labeled by area.") },
            { key:'page_layers',       label:(globalThis.PlatformLanguage?.text("settings","m_432bc7ebc20bc1","Layers Page") ?? "Layers Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_layers","One page per drawing layer, for roofs measured in layers.") ?? "One page per drawing layer, for roofs measured in layers.") },
            { key:'page_summary',      label:(globalThis.PlatformLanguage?.text("settings","m_fc219f2d0ecfc3","Summary Page") ?? "Summary Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_summary","Totals for area, squares, pitch and line lengths.") ?? "Totals for area, squares, pitch and line lengths.") },
            { key:'page_materials',    label:(globalThis.PlatformLanguage?.text("settings","m_e9ee0bad870418","Materials Page") ?? "Materials Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_materials","Material quantities, split between steep and low-slope areas. Not included in commercial reports.") ?? "Material quantities, split between steep and low-slope areas. Not included in commercial reports.") },
            { key:'page_ventilation',  label:(globalThis.PlatformLanguage?.text("settings","m_88f92e585f73ad","Ventilation Page") ?? "Ventilation Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_ventilation","An attic ventilation estimate. Not included in commercial reports.") ?? "An attic ventilation estimate. Not included in commercial reports.") },
            { key:'page_notes',        label:(globalThis.PlatformLanguage?.text("settings","m_759a7d617116ef","Customer Notes Page") ?? "Customer Notes Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_notes","The roof outline with the customer-facing notes.") ?? "The roof outline with the customer-facing notes.") }
          ]
        },
        {
          title: (globalThis.PlatformLanguage?.text("settings","m_18983950eaed3f","Add-ons") ?? "Add-ons"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","m_8b4821f78477b0","When add-ons are ordered, choose whether their pages should be included in the customer PDF.") ?? "When add-ons are ordered, choose whether their pages should be included in the customer PDF."),
          items: [
            { key:'page_gutters', short:(globalThis.PlatformLanguage?.text("settings","rp_short_gutters","Gutters (when ordered)") ?? "Gutters (when ordered)"), label:(globalThis.PlatformLanguage?.text("settings","m_8d9d09be0b319b","Include gutters page when gutters are ordered") ?? "Include gutters page when gutters are ordered"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_page_gutters","Adds the gutters page to the customer PDF whenever gutters were ordered with the report.") ?? "Adds the gutters page to the customer PDF whenever gutters were ordered with the report.") }
          ]
        },
        {
          exteriors: true,
          title: (globalThis.PlatformLanguage?.text("settings","rp_section_exterior_pages","Full Exterior pages") ?? "Full Exterior pages"),
          subtitle: (globalThis.PlatformLanguage?.text("settings","rp_section_exterior_pages_sub","Choose the Full Exterior pages included in every future customer PDF of a Full Exterior report. The internal PDF keeps every page.") ?? "Choose the Full Exterior pages included in every future customer PDF of a Full Exterior report. The internal PDF keeps every page."),
          items: [
            { key:'ext_page_summary', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_summary","Exterior Summary Page") ?? "Exterior Summary Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_summary","Wall area, openings and the other exterior totals.") ?? "Wall area, openings and the other exterior totals.") },
            { key:'ext_page_elevations', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_elevations","Elevation Pages") ?? "Elevation Pages"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_elevations","The front, back, left and right elevations with every wall face, and faces hidden behind other walls.") ?? "The front, back, left and right elevations with every wall face, and faces hidden behind other walls.") },
            { key:'ext_page_dimensions', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_dimensions","Wall Dimension Pages") ?? "Wall Dimension Pages"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_dimensions","Each wall face and trim face drawn with its dimensions.") ?? "Each wall face and trim face drawn with its dimensions.") },
            { key:'ext_page_openings', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_openings","Opening Schedule") ?? "Opening Schedule"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_openings","Every window, door and garage door with its size and trim.") ?? "Every window, door and garage door with its size and trim.") },
            { key:'ext_page_quantities', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_quantities","Exterior Quantities") ?? "Exterior Quantities"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_quantities","Measured lengths, trim by kind and net wall area by material.") ?? "Measured lengths, trim by kind and net wall area by material.") },
            { key:'ext_page_allowances', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_allowances","Material Allowances") ?? "Material Allowances"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_allowances","Wall material areas and squares with waste allowances.") ?? "Wall material areas and squares with waste allowances.") },
            { key:'ext_page_notes', label:(globalThis.PlatformLanguage?.text("settings","rp_ext_page_notes","Wall Notes Page") ?? "Wall Notes Page"), tip:(globalThis.PlatformLanguage?.text("settings","rp_tip_ext_page_notes","The elevations with the report's wall notes.") ?? "The elevations with the report's wall notes.") }
          ]
        }
      ];
      // Exterior sections show only to organizations with Full Exterior reports.
      for (let i = sections.length - 1; i >= 0; i--) {
        if (sections[i].exteriors && !exteriorReportsEnabled()) { sections.splice(i, 1); continue; }
        if (sections[i].pitch && !reportPitchEnabled()) { sections.splice(i, 1); continue; }
        sections[i].items = sections[i].items.filter(item => !item.exteriors || exteriorReportsEnabled());
      }
      const reportToggleTarget = key => key === 'pitch_notation' ? (state.report_preferences ||= {}) : GENERAL_REPORT_TOGGLES.has(key) ? (state.report_general ||= mergeGeneralReportSettings(null)) : state.report_customer;
      const wrap = $('#rpToggles', paneReports);
      // The live report preview: every page of the customer and internal PDFs for the sample report.
      const renderSample = () => {
        const host = $('#rpPreview', paneReports);
        if (!host) return;
        // Organizations with Full Exterior reports can switch the sample between a roof-only and a Full Exterior report.
        const general = state.report_general || {};
        const draw = () => window.FirstMateReportPreview?.render(host, { settings:state.report_customer, general, logo:logoKey(state.logo), primary:state.primary, secondary:state.secondary, exteriors:exteriorReportsEnabled(), orientation:general.report_orientation === 'landscape' ? 'landscape' : 'portrait', exteriorOrientation:general.exterior_report_orientation === 'portrait' ? 'portrait' : 'landscape' });
        if (window.FirstMateReportPreview) { draw(); return; }
        if (!window.__fmReportPreviewLoading) window.__fmReportPreviewLoading = new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = '/libraries/apps/settings/report-preview.js?v=20261102-exterior-sample'; script.onload = resolve; script.onerror = reject; document.head.append(script); });
        window.__fmReportPreviewLoading.then(draw).catch(() => { window.__fmReportPreviewLoading = null; host.textContent = settingsText("fm_report_preview_failed", "The report preview could not load."); });
      };
      renderSample();
      if (wrap) {
        // A setting with `choices` is one of its values (Portrait / Landscape); the rest are on/off toggles.
        const makeChoice = (it) => {
          const value = it.value ? it.value() : reportToggleTarget(it.key)[it.key];
          return `<div class="rp-choice"${it.tip ? ` data-fm-tooltip="${escapeHtml(it.tip)}"` : ''}><span class="rp-label">${escapeHtml(it.label)}</span><span class="rp-seg" role="group" aria-label="${escapeHtml(it.label)}">${it.choices.map(([v, l]) => `<button type="button" class="rp-seg-btn${value === v ? ' on' : ''}" data-choice="${escapeHtml(it.key)}" data-value="${escapeHtml(v)}" aria-pressed="${value === v}">${escapeHtml(l)}</button>`).join('')}</span></div>`;
        };
        wrap.innerHTML = sections.map(section => `${section.customerStart ? `
          <div class="rp-group">
            <div class="rp-groupTitle">${escapeHtml(settingsText('rp_group_customer', 'Customer PDF'))}</div>
            <p class="rp-groupNote">${escapeHtml(settingsText('rp_group_customer_note', 'Choose what the customer PDF includes as well. The internal PDF always has every page.'))}</p>
          </div>` : ''}
          <section class="rp-section">
            <div class="rp-sectionHead">
              <div class="rp-sectionTitle">${escapeHtml(section.title)} <span class="fm-ui-help" tabindex="0" role="img" aria-label="${escapeHtml(section.subtitle)}" data-fm-tooltip="${escapeHtml(section.subtitle)}">?</span></div>
            </div>
            <div class="rp-tgrid">
              ${section.items.map(it => it.choices ? makeChoice(it) : makeToggleBtn({
                key: it.key,
                label: it.label,
                tip: it.tip,
                value: reportToggleOn(reportToggleTarget(it.key), it.key)
              })).join('')}
            </div>
          </section>
        `).join('');
        wrap.querySelectorAll('[data-choice]').forEach(btn => {
          btn.addEventListener('click', () => {
            const key = btn.getAttribute('data-choice'), value = btn.getAttribute('data-value');
            reportToggleTarget(key)[key] = value;
            btn.parentElement.querySelectorAll('[data-choice]').forEach(other => { const on = other === btn; other.classList.toggle('on', on); other.setAttribute('aria-pressed', String(on)); });
            renderSample();
          });
        });
        wrap.querySelectorAll('.rp-toggle').forEach(btn=>{
          btn.addEventListener('click', ()=>{
            const k = btn.getAttribute('data-key');
            if (!k) return;
            const target = reportToggleTarget(k), next = !reportToggleOn(target, k);
            target[k] = REPORT_TOGGLE_VALUES[k] ? REPORT_TOGGLE_VALUES[k][next ? 0 : 1] : next;
            btn.classList.toggle('on', next);
            btn.classList.toggle('off', !next);
            btn.setAttribute('data-val', next ? '1' : '0');
            btn.setAttribute('aria-pressed', next ? 'true' : 'false');
            const st = btn.querySelector('.rp-state');
            if (st) st.textContent = next ? settingsText("fm_on", "On") : settingsText("fm_off", "Off");
            renderSample();
          });
        });
      }
    }
    // =========================================================================
    //  MONTHLY STATEMENT
    // =========================================================================
    function msCacheKey(m, y){ return `${y}-${String(m).padStart(2,'0')}`; }
    function msIsCurrentMonth(m, y){
      const now = new Date();
      return m === (now.getMonth()+1) && y === now.getFullYear();
    }
    function msIsFutureMonth(m, y){
      const now = new Date();
      const nowKey = now.getFullYear() * 100 + (now.getMonth()+1);
      const testKey = y * 100 + m;
      return testKey > nowKey;
    }
    function msFormatDate(iso){
      if (!iso) return '-';
      const d = new Date(iso);
      if (!isFinite(d.getTime())) return iso;
      return d.toLocaleDateString(companyFormatLocale(), { month:'short', day:'numeric', year:'numeric' });
    }
    function msStatusLabel(st){
      const s = String(st || '').toLowerCase().trim();
      if (s === 'completed') return settingsText("fm_completed", "Completed");
      if (s === 'rejected' || s === 'rejected_no_coverage') return settingsText("fm_rejected", "Rejected");
      return settingsText("fm_processing", "Processing");
    }
    function msStatusClass(st){
      const s = String(st || '').toLowerCase().trim();
      if (s === 'completed') return 'completed';
      if (s === 'rejected' || s === 'rejected_no_coverage') return 'rejected';
      return '';
    }
    function msMoney(v){
      const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''));
      return Number.isFinite(n) ? n : 0;
    }
    function msMoneyText(v){
      const amount = Math.round(msMoney(v) * 100) / 100;
      return settingsNumber(amount);
    }
    function msReason(row){
      return String(row?.reason || '').toLowerCase().trim();
    }
    function msLedgerMeta(row){
      return (row?.meta && typeof row.meta === 'object') ? row.meta : {};
    }
    function msLedgerRequestType(row){
      const meta = msLedgerMeta(row);
      return String(
        row?.request_type
        || row?.report_request_type
        || row?.followup_type
        || meta.request_type
        || meta.report_request_type
        || meta.followup_type
        || meta.type
        || ''
      ).toLowerCase().trim();
    }
    function msLedgerStructureCount(row){
      const meta = msLedgerMeta(row);
      const direct = Number(row?.structure_count ?? row?.additional_structure_count ?? meta.structure_count ?? meta.additional_structure_count ?? 0) || 0;
      if (direct > 0) return direct;
      const pins = Array.isArray(row?.pins) ? row.pins : (Array.isArray(meta.pins) ? meta.pins : []);
      return pins.length;
    }
    function msIsAdditionalStructureLedger(row){
      const r = msReason(row);
      const meta = msLedgerMeta(row);
      if (msLedgerRequestType(row) === 'additional_structure') return true;
      if ([
        'additional_structure',
        'additional_structure_request',
        'additional_structure_request_refund',
        'report_additional_structure',
        'report_additional_structure_request',
        'report_additional_structure_request_refund',
        'report_rework_additional_structure',
        'firstmeasure_additional_structure',
        'firstmeasure_report_additional_structure'
      ].includes(r)) return true;
      const haystack = [
        row?.label,
        row?.description,
        row?.memo,
        meta.label,
        meta.description,
        meta.memo,
        meta.notes,
        meta.billing_label,
        meta.billing_description,
        meta.billing_reason
      ].map((value) => String(value || '').toLowerCase()).join(' ');
      return haystack.includes('additional structure');
    }
    function msIsAdditionalStructureRefund(row){
      return msIsAdditionalStructureLedger(row) && msReason(row).includes('refund');
    }
    function msLedgerReasonLabel(row){
      if (msIsAdditionalStructureRefund(row)) return 'additional_structure_refund';
      if (msIsAdditionalStructureLedger(row)) return 'additional_structure';
      return msReason(row) || 'adjustment';
    }
    function msLedgerTitle(row){
      const r = msReason(row);
      if (msIsAdditionalStructureRefund(row)) return settingsText("fm_additional_structure_refund", "Additional structure refund");
      if (msIsAdditionalStructureLedger(row)) return settingsText("fm_additional_structure_request", "Additional structure request");
      if (r === 'order_submitted') return settingsText("fm_report_ordered", "Report ordered");
      if (r === 'stripe_checkout_paid') return settingsText("fm_payment_received", "Payment received");
      if (r === 'stripe_auto_topup') return settingsText("fm_auto_top_up", "Auto top-up");
      if (r === 'coupon_redeem') return settingsText("fm_promo_credit_applied", "Promo credit applied");
      if (r === 'cancellation_refund') return settingsText("fm_cancellation_refund", "Cancellation refund");
      if (r === 'firstmeasure_expedite_missed_promise_refund') return settingsText("fm_expedite_refund", "Expedite refund");
      if (r === 'order_expedite_upgrade') return settingsText("fm_expedite_fee", "Expedite fee");
      if (r === 'order_expedite_upgrade_refund') return settingsText("fm_expedite_fee_refund", "Expedite fee refund");
      if (r.indexOf('refund') !== -1) return settingsText("fm_refund", "Refund");
      if (r.indexOf('stripe') === 0) return settingsText("fm_payment_received", "Payment received");
      return settingsText("fm_credit_adjustment", "Credit adjustment");
    }
    function msLedgerSub(row){
      const meta = msLedgerMeta(row);
      const r = msReason(row);
      const parts = [];
      const address = String(meta.address || row?.address || '').trim();
      const projectType = String(meta.project_type || '').trim();
      const reportMode = String(meta.report_mode || '').trim();
      const by = String(row?.applied_for_user_email || row?.by_email || meta.by_email || '').trim();
      const sid = String(meta.session_id || row?.session_id || '').trim();
      if (msIsAdditionalStructureLedger(row)) {
        const count = msLedgerStructureCount(row);
        if (address) parts.push(address);
        parts.push(msIsAdditionalStructureRefund(row)
          ? settingsText("fm_additional_structure_request_refund", "Additional structure request refund")
          : (count > 0 ? settingsText("fm_additional_structure_count", "{count, plural, one {# additional structure} other {# additional structures}}", {count:count}) : settingsText("fm_additional_structure_added_to_report", "Additional structure added to report")));
        if (projectType) parts.push(billingDomainLabel(projectType));
        if (by) parts.push(by);
        if (sid) parts.push(settingsText("fm_ref_reference", "Ref {reference}", {reference:sid.slice(-8)}));
        return parts.join(' - ');
      }
      if (address) parts.push(address);
      if (projectType && r === 'order_submitted') parts.push(billingDomainLabel(projectType));
      if (reportMode && r === 'order_submitted') parts.push(billingDomainLabel(reportMode));
      if (sid) parts.push(settingsText("fm_ref_reference", "Ref {reference}", {reference:sid.slice(-8)}));
      if (by) parts.push(by);
      return parts.join(' - ');
    }
    function msLedgerAmountText(row){
      const delta = msMoney(row?.delta);
      if (delta > 0) return `+${window.PlatformCommerce.credit(delta)}`;
      if (delta < 0) return `-${window.PlatformCommerce.credit(Math.abs(delta))}`;
      return window.PlatformCommerce.credit(0);
    }
    function msCsvCell(value){
      return `"${String(value ?? '').replace(/"/g, '""')}"`;
    }
    // Mirrors creditLedgerEntryKind in v1/platform/credit_statement.ts: a
    // refund adds credit back but is not a payment.
    function msLedgerKind(row){
      if (!(msMoney(row?.delta) > 0)) return 'charge';
      const r = msReason(row);
      if (['customer_cancelled_inside_grace_period','instant_no_coverage_refund','instant_partial_no_coverage','instant_no_coverage','missed_delivery_window','api_firstmeasure_order_funding_rollback'].includes(r)
        || /refund|cancel|rollback|revers/.test(r)
        || msLedgerMeta(row).source_charge) return 'refund';
      if (['purchase','credit_purchase','credits_purchase','credits_loaded'].includes(r) || r.indexOf('stripe_') === 0) return 'payment';
      return 'credit';
    }
    function msTransactions(){
      const d = msState.data || {};
      return Array.isArray(d.transactions) ? d.transactions : (Array.isArray(d.ledger) ? d.ledger : []);
    }
    async function msLoadMonth(month, year, forceRefresh){
      if (canPlatformBilling) return;
      if (!canBilling || !paneBilling) return;
      const key = msCacheKey(month, year);
      const summaryEl = $('#msSummary', paneBilling);
      const actionsEl = $('#msActions', paneBilling);
      const labelEl   = $('#msMonthLabel', paneBilling);
      const prevBtn   = $('#msPrev', paneBilling);
      const nextBtn   = $('#msNext', paneBilling);
      // Update label
      if (labelEl) labelEl.textContent = statementMonth(month, year);
      // Disable forward past current month
      if (nextBtn) nextBtn.disabled = msIsCurrentMonth(month, year);
      // Check cache (skip for current month to stay fresh, unless explicitly cached)
      if (!forceRefresh && msState.cache[key] && !msIsCurrentMonth(month, year)){
        msState.data = msState.cache[key];
        msRenderSummary();
        return;
      }
      // Loading state
      msState.loading = true;
      if (summaryEl) summaryEl.innerHTML = `<div class="ms-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf106559e52254","Loading...") ?? "Loading...")}</div>`;
      if (actionsEl) actionsEl.style.display = 'none';
      const result = await fetchMonthlyStatement(month, year);
      msState.loading = false;
      if (!result.ok){
        if (summaryEl) summaryEl.innerHTML = `<div class="ms-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_f0a85f09c9685a","Could not load statement.") ?? "Could not load statement.")}</div>`;
        return;
      }
      msState.data = result;
      msState.cache[key] = result;
      msRenderSummary();
    }
    function msRenderSummary(){
      if (!canBilling || !paneBilling) return;
      const d = msState.data;
      const summaryEl = $('#msSummary', paneBilling);
      const actionsEl = $('#msActions', paneBilling);
      if (!d){
        if (summaryEl) summaryEl.innerHTML = `<div class="ms-loading">${(globalThis.PlatformLanguage?.htmlText("settings","m_c3ebc95d5c864c","No data.") ?? "No data.")}</div>`;
        if (actionsEl) actionsEl.style.display = 'none';
        return;
      }
      const transactions = msTransactions();
      const refundRows = transactions.filter(t => msLedgerKind(t) === 'refund');
      const serverSplitsRefunds = d.total_refunds !== undefined && d.total_refunds !== null;
      const refundsIn = serverSplitsRefunds ? msMoney(d.refunds_in) : refundRows.reduce((sum, t) => sum + msMoney(t?.delta), 0);
      const refundCount = serverSplitsRefunds ? Number(d.total_refunds) || 0 : refundRows.length;
      const totalIn = serverSplitsRefunds ? msMoney(d.total_in) : Math.max(0, msMoney(d.total_in) - refundsIn);
      const totalOut = msMoney(d.total_out ?? d.total_spent);
      const net = msMoney(d.net_change);
      const orderCount = d.total_orders || transactions.filter(t => msReason(t) === 'order_submitted').length;
      const paymentCount = serverSplitsRefunds ? Number(d.total_payments) || 0 : transactions.filter(t => msLedgerKind(t) === 'payment').length;

      if (summaryEl){
        summaryEl.innerHTML = `
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","m_ad68f8741d9002","Transactions") ?? "Transactions")}</div>
            <div class="ms-statVal">${escapeHtml(settingsNumber(transactions.length))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","m_0e0f5712c06ace","Payments In") ?? "Payments In")}</div>
            <div class="ms-statVal">+${String(window.PlatformCommerce.credit(totalIn))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","statement_refunds_in","Refunds") ?? "Refunds")}</div>
            <div class="ms-statVal">+${String(window.PlatformCommerce.credit(refundsIn))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","m_84a960ac02e33a","Orders / Debits") ?? "Orders / Debits")}</div>
            <div class="ms-statVal">${String(window.PlatformCommerce.credit(totalOut))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","m_705ca6f25ef6d8","Net Change") ?? "Net Change")}</div>
            <div class="ms-statVal">${String(net >= 0 ? '+' : '-')}${String(window.PlatformCommerce.credit(Math.abs(net)))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","m_320155f7cd8ad0","Order Count") ?? "Order Count")}</div>
            <div class="ms-statVal">${escapeHtml(settingsNumber(orderCount))}</div>
          </div>
          <div class="ms-stat">
            <div class="ms-statLabel">${(globalThis.PlatformLanguage?.htmlText("settings","statement_payment_refund_count","Payments / Refunds") ?? "Payments / Refunds")}</div>
            <div class="ms-statVal">${escapeHtml(settingsNumber(paymentCount))} / ${escapeHtml(settingsNumber(refundCount))}</div>
          </div>
        `;
      }
      if (actionsEl) actionsEl.style.display = transactions.length ? 'flex' : 'none';
    }

    function msOpenDetailModal(){
      const d = msState.data;
      if (!d) return;
      const orders = d.orders || [];
      const monthLabel = statementMonth(msState.month || 1, msState.year);
      const total = d.total_spent || 0;

      // --- Compute reimbursement total ---
      let totalReimbursed = 0;
      for (const o of orders){
        if (o.rejected){
          totalReimbursed += parseFloat(o.reimbursed_amount ?? o.cost ?? 0) || 0;
        }
      }

      const back = document.createElement('div');
      back.className = 'ms-modalBack';

      let tableHtml = '';
      if (!orders.length){
        tableHtml = `<div class="ms-mEmpty"><i class="fas fa-inbox"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_266ebb424b785c"," No reports ordered this month.") ?? " No reports ordered this month.")}</div>`;
      } else {
        const rows = orders.map((o, idx) => {
          const stCls = msStatusClass(o.status);
          const costTxt = o.rejected ? `<span style="opacity:.45;">${window.PlatformCommerce.credit(0)}</span>` : `${window.PlatformCommerce.credit(o.cost || 0)}`;

          // Reimbursement cell: show amount for rejected orders, dash for others
          const reimb = o.rejected ? (parseFloat(o.reimbursed_amount ?? o.cost ?? 0) || 0) : 0;
          const reimbTxt = o.rejected
            ? `<span style="color:#1e7e34; font-weight:1000;">+${window.PlatformCommerce.credit(reimb)}</span>`
            : '<span style="opacity:.3;">-</span>';

          // Optional rejection reason sub-line under address
          const reasonHtml = (o.rejected && (o.rejection_reason || o.rejection_note))
            ? `<div style="margin-top:4px; font-size:11px; font-weight:800; color:#b0261e;"><i class="fas fa-circle-info"></i> ${escapeHtml(o.rejection_note || o.rejection_reason || '')}</div>`
            : '';

          // Optional reimbursed-at date under reimbursement amount
          const reimbDateHtml = (o.rejected && o.reimbursed_at)
            ? `<div style="margin-top:3px; font-size:10px; font-weight:800; color:#888;">${msFormatDate(o.reimbursed_at)}</div>`
            : '';

          return `
            <tr>
              <td style="font-variant-numeric:tabular-nums; color:#777; font-weight:950;">${idx+1}</td>
              <td>
                <div class="ms-addr">${escapeHtml(o.address || '-')}</div>
                ${o.issuer_name ? `<div class="ms-issuer">${escapeHtml(o.issuer_name)}${o.issuer_email ? ` (${escapeHtml(o.issuer_email)})` : ''}</div>` : ''}
                ${reasonHtml}
              </td>
              <td>${msFormatDate(o.created_at)}</td>
              <td><span class="ms-typePill">${escapeHtml(o.project_type || 'residential')}</span></td>
              <td><span class="ms-statusPill ${stCls}">${escapeHtml(msStatusLabel(o.status))}</span></td>
              <td class="right"><span class="ms-cost ${o.rejected ? 'zero' : ''}">${costTxt}</span></td>
              <td class="right">${reimbTxt}${reimbDateHtml}</td>
            </tr>
          `;
        }).join('');

        tableHtml = `
          <table class="ms-table">
            <thead><tr>
              <th style="width:40px;">#</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_53d803cdbe9ab1","Address") ?? "Address")}</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2a0b11100c22a4","Date") ?? "Date")}</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2e88df13ca7101","Type") ?? "Type")}</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_1352cafa75b8da","Status") ?? "Status")}</th>
              <th class="right">${(globalThis.PlatformLanguage?.htmlText("settings","m_272ede761be170","Cost") ?? "Cost")}</th>
              <th class="right">${(globalThis.PlatformLanguage?.htmlText("settings","m_54833ca7291df9","Reimbursed") ?? "Reimbursed")}</th>
            </tr></thead>
            <tbody>${String(rows)}</tbody>
          </table>
        `;
      }

      // Footer: show total + reimbursement summary
      const reimbFooter = totalReimbursed > 0
        ? ` &nbsp;&middot;&nbsp; Reimbursed: <b style="color:#1e7e34;">+${window.PlatformCommerce.credit(totalReimbursed)}</b>`
        : '';

      back.innerHTML = `
        <div class="ms-modal">
          <div class="ms-mHeader">
            <div class="ms-mTitle"><i class="fas fa-file-invoice-dollar"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_a22b1aeb23e4aa",` Statement - ${v0}`,{v0}) ?? ` Statement - ${v0}`)(escapeHtml(monthLabel))}</div>
            <button class="ms-mClose" type="button"><i class="fas fa-xmark"></i></button>
          </div>
          <div class="ms-mBody">${String(tableHtml)}</div>
          <div class="ms-mFooter">
            <div class="ms-mFooterLeft">${(globalThis.PlatformLanguage?.htmlText('settings','fm_statement_report_count',`${orders.length} report${orders.length === 1 ? '' : 's'} - Total: `,{count:orders.length}) ?? `${orders.length} reports - Total: `)}<b>${window.PlatformCommerce.credit(total)}</b>${String(reimbFooter)}</div>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              <button class="cs-btn ghost" id="msModalExport" type="button"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9c51f57f58f776"," Export CSV") ?? " Export CSV")}</button>
              <button class="cs-btn ghost" id="msModalClose" type="button">${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}</button>
            </div>
          </div>
        </div>
      `;

      const close = ()=> back.remove();
      let downOnBackdrop = false;
      back.addEventListener('mousedown', (e)=>{ downOnBackdrop = (e.target === back); });
      back.addEventListener('mouseup', (e)=>{ if (downOnBackdrop && e.target === back) close(); downOnBackdrop = false; });
      back.querySelector('.ms-mClose').addEventListener('click', close);
      back.querySelector('#msModalClose').addEventListener('click', close);
      back.querySelector('#msModalExport').addEventListener('click', ()=> msExportCsv());
      document.body.appendChild(back);
    }

    function msExportCsv(){
      const d = msState.data;
      if (!d) return;
      const orders = d.orders || [];
      const monthLabel = statementMonth(msState.month || 1, msState.year);

      // --- Compute reimbursement total ---
      let totalReimbursed = 0;

      // Build CSV - added "Reimbursed" as the last column
      const headers = ["#", settingsText("fm_statement_address", "Address"), settingsText("fm_statement_ordered_by", "Ordered By"), settingsText("fm_statement_date_ordered", "Date Ordered"), settingsText("fm_statement_project_type", "Project Type"), settingsText("fm_statement_status", "Status"), settingsText("fm_statement_cost", "Cost"), settingsText("fm_statement_reimbursed", "Reimbursed")];
      const rows = orders.map((o, idx) => {
        const reimb = o.rejected ? (parseFloat(o.reimbursed_amount ?? o.cost ?? 0) || 0) : 0;
        totalReimbursed += reimb;
        return [
          idx + 1,
          `"${String(o.address || '').replace(/"/g, '""')}"`,
          `"${String(o.issuer_name || '').replace(/"/g, '""')}${o.issuer_email ? ' (' + o.issuer_email + ')' : ''}"`,
          o.created_at || '',
          o.project_type || 'residential',
          msStatusLabel(o.status),
          o.rejected ? 0 : (o.cost || 0),
          reimb || 0,
        ];
      });

      // Add totals row - includes reimbursement total
      rows.push(['', '', '', '', '', settingsText('fm_statement_total','Total'), d.total_spent || 0, totalReimbursed]);

      const csvContent = [
        headers.map(msCsvCell).join(','),
        ...rows.map(r => r.join(','))
      ].join('\n');

      // Trigger download
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `statement_${monthLabel.replace(/\s+/g, '_')}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast((globalThis.PlatformLanguage?.text("settings","m_59ebacf34982ab","Exported") ?? "Exported"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_e11a8e05688a43",`CSV downloaded for ${v0}.`,{v0}) ?? `CSV downloaded for ${v0}.`)(monthLabel), true);
    }

    function msOpenDetailModal(){
      const d = msState.data;
      if (!d) return;
      const transactions = msTransactions();
      const monthLabel = statementMonth(msState.month || 1, msState.year);

      const back = document.createElement('div');
      back.className = 'ms-modalBack';

      let tableHtml = '';
      if (!transactions.length){
        tableHtml = `<div class="ms-mEmpty"><i class="fas fa-inbox"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_a289561ff24546"," No billing transactions this month.") ?? " No billing transactions this month.")}</div>`;
      } else {
        const rows = transactions.map((row, idx) => {
          const amount = msLedgerAmountText(row);
          const isPos = amount.startsWith('+');
          return `
            <tr>
              <td style="font-variant-numeric:tabular-nums; color:#777; font-weight:950;">${idx+1}</td>
              <td>
                <div class="ms-addr">${escapeHtml(msLedgerTitle(row))}</div>
                ${msLedgerSub(row) ? `<div class="ms-issuer">${escapeHtml(msLedgerSub(row))}</div>` : ''}
              </td>
              <td>${msFormatDate(row.ts || row.ts_utc || row.created_at)}</td>
              <td><span class="ms-typePill">${escapeHtml(msLedgerTitle(row))}</span></td>
              <td class="right"><span class="ms-cost ${isPos ? 'zero' : ''}" style="${isPos ? 'color:#1e7e34;' : ''}">${escapeHtml(amount)}</span></td>
            </tr>
          `;
        }).join('');

        tableHtml = `
          <table class="ms-table">
            <thead><tr>
              <th style="width:40px;">#</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_5694d10a9d286e","Transaction") ?? "Transaction")}</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_2a0b11100c22a4","Date") ?? "Date")}</th>
              <th>${(globalThis.PlatformLanguage?.htmlText("settings","m_6480ed19528b5a","Reason") ?? "Reason")}</th>
              <th class="right">${(globalThis.PlatformLanguage?.htmlText("settings","m_2b8c3448fa87a1","Amount") ?? "Amount")}</th>
            </tr></thead>
            <tbody>${String(rows)}</tbody>
          </table>
        `;
      }

      const net = msMoney(d.net_change);
      back.innerHTML = `
        <div class="ms-modal">
          <div class="ms-mHeader">
            <div class="ms-mTitle"><i class="fas fa-file-invoice-dollar"></i>${((v0) => globalThis.PlatformLanguage?.htmlText("settings","m_a22b1aeb23e4aa",` Statement - ${v0}`,{v0}) ?? ` Statement - ${v0}`)(escapeHtml(monthLabel))}</div>
            <button class="ms-mClose" type="button"><i class="fas fa-xmark"></i></button>
          </div>
          <div class="ms-mBody">${String(tableHtml)}</div>
          <div class="ms-mFooter">
            <div class="ms-mFooterLeft">${escapeHtml(settingsText("fm_statement_transaction_count", "{count, plural, one {# transaction} other {# transactions}} - Net: ", {count:transactions.length}))}<b>${String(net >= 0 ? '+' : '-')}${String(window.PlatformCommerce.credit(Math.abs(net)))}</b></div>
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              <button class="cs-btn ghost" id="msModalExport" type="button"><i class="fas fa-download"></i>${(globalThis.PlatformLanguage?.htmlText("settings","m_9c51f57f58f776"," Export CSV") ?? " Export CSV")}</button>
              <button class="cs-btn ghost" id="msModalClose" type="button">${(globalThis.PlatformLanguage?.htmlText("settings","m_3742924668fb10","Close") ?? "Close")}</button>
            </div>
          </div>
        </div>
      `;

      const close = ()=> back.remove();
      let downOnBackdrop = false;
      back.addEventListener('mousedown', (e)=>{ downOnBackdrop = (e.target === back); });
      back.addEventListener('mouseup', (e)=>{ if (downOnBackdrop && e.target === back) close(); downOnBackdrop = false; });
      back.querySelector('.ms-mClose').addEventListener('click', close);
      back.querySelector('#msModalClose').addEventListener('click', close);
      back.querySelector('#msModalExport').addEventListener('click', ()=> msExportCsv());
      document.body.appendChild(back);
    }

    function msExportCsv(){
      const d = msState.data;
      if (!d) return;
      const transactions = msTransactions();
      const monthLabel = statementMonth(msState.month || 1, msState.year);
      const headers = ["#", settingsText("fm_statement_date", "Date"), settingsText("fm_statement_transaction", "Transaction"), settingsText("fm_statement_details", "Details"), settingsText("fm_statement_reason", "Reason"), settingsText("fm_statement_amount", "Amount"), settingsText("fm_statement_balance_after", "Balance After")];
      const rows = transactions.map((row, idx) => [
        idx + 1,
        msCsvCell(row.ts || row.ts_utc || row.created_at || ''),
        msCsvCell(msLedgerTitle(row)),
        msCsvCell(msLedgerSub(row)),
        msCsvCell(msLedgerTitle(row)),
        msMoney(row?.delta),
        row?.balance_after == null ? '' : msMoney(row.balance_after),
      ]);

      rows.push([
        '',
        '',
        msCsvCell(settingsText("fm_statement_total", "Total")),
        '',
        '',
        msMoney(d.net_change),
        '',
      ]);

      const csvContent = [
        headers.map(msCsvCell).join(','),
        ...rows.map(r => r.join(','))
      ].join('\n');

      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `statement_${monthLabel.replace(/\s+/g, '_')}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast((globalThis.PlatformLanguage?.text("settings","m_59ebacf34982ab","Exported") ?? "Exported"), ((v0) => globalThis.PlatformLanguage?.text("settings","m_e11a8e05688a43",`CSV downloaded for ${v0}.`,{v0}) ?? `CSV downloaded for ${v0}.`)(monthLabel), true);
    }

    function wireStatementControls(){
      if (!canBilling || !paneBilling) return;
      const prevBtn = $('#msPrev', paneBilling);
      const nextBtn = $('#msNext', paneBilling);
      const viewBtn = $('#msViewDetail', paneBilling);
      const exportBtn = $('#msExportCsv', paneBilling);
      if (prevBtn && !prevBtn.__wired){
        prevBtn.__wired = true;
        prevBtn.addEventListener('click', ()=>{
          msState.month--;
          if (msState.month < 1){ msState.month = 12; msState.year--; }
          msLoadMonth(msState.month, msState.year, false);
        });
      }
      if (nextBtn && !nextBtn.__wired){
        nextBtn.__wired = true;
        nextBtn.addEventListener('click', ()=>{
          if (msIsCurrentMonth(msState.month, msState.year)) return;
          msState.month++;
          if (msState.month > 12){ msState.month = 1; msState.year++; }
          if (msIsFutureMonth(msState.month, msState.year)){
            // snap back
            const now = new Date();
            msState.month = now.getMonth()+1;
            msState.year = now.getFullYear();
          }
          msLoadMonth(msState.month, msState.year, false);
        });
      }
      if (viewBtn && !viewBtn.__wired){
        viewBtn.__wired = true;
        viewBtn.addEventListener('click', ()=> msOpenDetailModal());
      }
      if (exportBtn && !exportBtn.__wired){
        exportBtn.__wired = true;
        exportBtn.addEventListener('click', ()=> msExportCsv());
      }
    }
    // =========================================================================
    //  RENDER BILLING (original + statement wiring)
    // =========================================================================
    function renderBilling(){
      if (!canBilling || !paneBilling) return;
      try { window.Portal?.credits?.refreshCredits?.(); } catch(e) {}
      if (!renderBilling._hist) {
        renderBilling._hist = {
          loading:false,
          loaded:false,
          lastLoadMs:0,
          events:[],
          ledger:[]
        };
      }
      const H = renderBilling._hist;
      // ---------- LEFT SIDE ----------
      const enabled = !!state.billing?.auto_topup?.enabled;
      const th = clampMoney(state.billing?.auto_topup?.threshold_dollars ?? BILL_MIN, BILL_MIN);
      const amt = clampMoney(state.billing?.auto_topup?.topup_dollars ?? BILL_MIN, BILL_MIN);
      const elToggle = $('#blEnableToggle', paneBilling);
      const elToggleText = $('#blEnableText', paneBilling);
      const elEnabledNote = $('#blEnabledNote', paneBilling);
      const elControls = $('#blControls', paneBilling);
      const elTh = $('#blThreshold', paneBilling);
      const elAmt = $('#blTopup', paneBilling);
      const elSubCopy = $('#blSubCopy', paneBilling);
      const elSummary = $('#blSummary', paneBilling);
      const btnThMinus = $('#blThMinus', paneBilling);
      const btnThPlus  = $('#blThPlus', paneBilling);
      const btnAmtMinus = $('#blAmtMinus', paneBilling);
      const btnAmtPlus  = $('#blAmtPlus', paneBilling);
      const blStatus = $('#blStatus', paneBilling);
      const blSave = $('#blSave', paneBilling);
      const blReload = $('#blReload', paneBilling);
      const blMinimumNote = $('#blMinimumNote', paneBilling);
      const stripe = state.billing?.stripe || {};
      const hasPM = !!stripe.has_payment_method;
      // Baseline snapshot (for "dirty" detection)
      if (!renderBilling._base) renderBilling._base = null;
      const baseNow = { enabled: !!enabled, th: th, amt: amt };
      if (!renderBilling._base || renderBilling._base._orgId !== state.id){
        renderBilling._base = { ...baseNow, _orgId: state.id };
      }
      function readUIValues(){
        const en = !!state.billing.auto_topup.enabled;
        const thNow = clampMoney(elTh?.value ?? state.billing.auto_topup.threshold_dollars, BILL_MIN);
        const amtNow = clampMoney(elAmt?.value ?? state.billing.auto_topup.topup_dollars, BILL_MIN);
        return { enabled: en, th: thNow, amt: amtNow };
      }
      function isDirty(){
        const b = renderBilling._base || baseNow;
        const v = readUIValues();
        return (v.enabled !== !!b.enabled) || (v.th !== b.th) || (v.amt !== b.amt);
      }
      function setMinimumMessage(text, isWarning){
        const nextText = text || settingsText("fm_billing_minimum", "Minimum auto top-up values are {amount}.", {amount:window.PlatformCommerce.credit(BILL_MIN)});
        if (blMinimumNote) blMinimumNote.textContent = nextText;
        if (blStatus) blStatus.textContent = text || '';
        if (blStatus) blStatus.style.color = isWarning ? '#b26a00' : '';
      }
      function syncBillingCopy(){
        if (!elSubCopy) return;
        elSubCopy.textContent = hasPM
          ? settingsText("fm_use_the_card_on_file_to_keep_your_account_funded_automatically", "Use the card on file to keep your account funded automatically.")
          : settingsText("fm_use_the_card_you_add_to_keep_your_account_funded_automatically", "Use the card you add to keep your account funded automatically.");
      }
      function syncSummary(){
        if (!elSummary) return;
        const thNow = clampMoney(elTh?.value ?? state.billing.auto_topup.threshold_dollars, BILL_MIN);
        const amtNow = clampMoney(elAmt?.value ?? state.billing.auto_topup.topup_dollars, BILL_MIN);
        if (!state.billing.auto_topup.enabled) {
          elSummary.style.display = 'none';
          elSummary.textContent = '';
          return;
        }
        elSummary.style.display = '';
        elSummary.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_f38174b09afe58_currency",`If your balance falls below ${v0}, we will automatically add ${v1} to your account.`,{v0,v1}) ?? `If your balance falls below ${v0}, we will automatically add ${v1} to your account.`)(window.PlatformCommerce.credit(thNow),window.PlatformCommerce.credit(amtNow));
        elSummary.textContent += ((v0,v1) => globalThis.PlatformLanguage?.text("settings","m_ae9d8c44e49371",` Each top-up charges ${v0}. ${v1}`,{v0,v1}) ?? ` Each top-up charges ${v0}. ${v1}`)(window.PlatformCommerce.cash(amtNow),window.PlatformCommerce.estimate(amtNow));
      }
      // Payment method row behavior
      const cardNote = $('#blCardNote', paneBilling);
      const btnUpdateCard = $('#blUpdateCard', paneBilling);
      function findPaymentRow(){
        if (btnUpdateCard) return btnUpdateCard.closest('.bl-row');
        if (cardNote) return cardNote.closest('.bl-row');
        return null;
      }
      const paymentRow = findPaymentRow();
      if (hasPM){
        if (paymentRow) paymentRow.style.display = '';
        if (btnUpdateCard) btnUpdateCard.innerHTML = `<i class="fas fa-pen"></i> ${escapeHtml(settingsText("fm_update_card", "Update card"))}`;
        if (cardNote){
          if (stripe.last4){
            const exp = (stripe.exp_month && stripe.exp_year) ? ' - ' + settingsText("fm_card_expiry", "Expires {date}", {date:new Intl.DateTimeFormat(companyFormatLocale(), {month:'2-digit',year:'2-digit',timeZone:'UTC'}).format(new Date(Date.UTC(stripe.exp_year,stripe.exp_month-1,1)))}) : '';
            const brand = stripe.brand ? String(stripe.brand) : settingsText("fm_card", "Card");
            cardNote.textContent = `${brand} **** ${stripe.last4}${exp}`;
          } else {
            cardNote.textContent = (globalThis.PlatformLanguage?.text("settings","m_583ba214ee8795","Set") ?? "Set");
          }
        }
        if (btnUpdateCard && !btnUpdateCard.__wired){
          btnUpdateCard.__wired = true;
          btnUpdateCard.addEventListener('click', async ()=>{
            if (blStatus) blStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_f38ed31a3188b8","Opening Stripe card setup...") ?? "Opening Stripe card setup...");
            const ret = await billingStartSetup();
            if (!ret.ok){
              if (blStatus) blStatus.textContent = '';
              showToast((globalThis.PlatformLanguage?.text("settings","m_daf33a38858624","Failed") ?? "Failed"), ret.error || '-', false);
              return;
            }
            if (blStatus) blStatus.textContent = '';
            window.location.href = ret.url;
          });
        }
      } else {
        if (paymentRow) paymentRow.style.display = 'none';
        if (btnUpdateCard) btnUpdateCard.innerHTML = `<i class="fas fa-credit-card"></i> ${escapeHtml(settingsText("fm_add_card", "Add Card"))}`;
      }
      syncBillingCopy();
      // Write clamped values to state + inputs
      state.billing.auto_topup.threshold_dollars = th;
      state.billing.auto_topup.topup_dollars = amt;
      if (elTh) elTh.value = String(th);
      if (elAmt) elAmt.value = String(amt);
      function ensureNoCardNote(){
        if (hasPM) {
          const old = $('#blNoCardNote', paneBilling);
          if (old) old.remove();
          return;
        }
        if (!elControls) return;
      }
      function ensureSavePlacement(){
        if (hasPM) {
          const row = $('#blSaveRow', paneBilling);
          if (row) row.remove();
          return;
        }
        if (!blSave || !elControls) return;
        let row = $('#blSaveRow', paneBilling);
        if (!row){
          row = document.createElement('div');
          row.id = 'blSaveRow';
          row.style.marginTop = '12px';
          row.style.display = 'flex';
          row.style.gap = '10px';
          row.style.flexWrap = 'wrap';
          row.style.alignItems = 'center';
          if (elControls.nextSibling) elControls.parentNode.insertBefore(row, elControls.nextSibling);
          else elControls.parentNode.appendChild(row);
        }
        if (blSave.parentNode !== row) row.appendChild(blSave);
      }
      function setEnabledUI(on){
        if (elToggle) elToggle.classList.toggle('on', !!on);
        if (elToggleText) elToggleText.textContent = on ? settingsText("fm_enabled", "Enabled") : settingsText("fm_disabled", "Disabled");
        if (elEnabledNote) elEnabledNote.textContent = on ? settingsText("fm_on", "On") : settingsText("fm_off", "Off");
        if (elControls) elControls.classList.toggle('bl-disabled', !on);
        const thVal = clampMoney(elTh?.value ?? th, BILL_MIN);
        const amtVal = clampMoney(elAmt?.value ?? amt, BILL_MIN);
        if (btnThMinus) btnThMinus.disabled = (!on) || (thVal <= BILL_MIN);
        if (btnAmtMinus) btnAmtMinus.disabled = (!on) || (amtVal <= BILL_MIN);
        if (btnThPlus) btnThPlus.disabled = !on;
        if (btnAmtPlus) btnAmtPlus.disabled = !on;
        if (elTh) elTh.disabled = !on;
        if (elAmt) elAmt.disabled = !on;
        syncSummary();
      }
      function updatePrimaryCta(){
        if (!blSave) return;
        if (hasPM){
          blSave.innerHTML = `<i class="fas fa-save"></i> ${escapeHtml(settingsText("fm_save", "Save"))}`;
          blSave.dataset.mode = 'save_only';
          return;
        }
        const dirty = isDirty();
        blSave.innerHTML = dirty
          ? `<i class="fas fa-save"></i> ${escapeHtml(settingsText("fm_save_and_add_card", "Save and Add Card"))}`
          : `<i class="fas fa-credit-card"></i> ${escapeHtml(settingsText("fm_add_card", "Add Card"))}`;
        blSave.dataset.mode = dirty ? 'save_then_card' : 'card_only';
      }
      // Initial UI
      setEnabledUI(enabled);
      ensureNoCardNote();
      ensureSavePlacement();
      updatePrimaryCta();
      setMinimumMessage('', false);
      syncSummary();
      // Toggle wiring
      if (elToggle && !elToggle.__wired){
        elToggle.__wired = true;
        elToggle.addEventListener('click', ()=>{
          state.billing.auto_topup.enabled = !state.billing.auto_topup.enabled;
          setEnabledUI(state.billing.auto_topup.enabled);
          ensureNoCardNote();
          updatePrimaryCta();
        });
      }
      function wireMoneyInput(inputEl, path){
        if (!inputEl || inputEl.__wired) return;
        inputEl.__wired = true;
        inputEl.addEventListener('input', ()=>{
          inputEl.value = String(inputEl.value || '').replace(/[^\d]/g,'').slice(0, 6);
          const raw = safeInt(inputEl.value, 0);
          const n = safeInt(inputEl.value, BILL_MIN);
          const v = Math.max(BILL_MIN, n || BILL_MIN);
          if (path === 'threshold') state.billing.auto_topup.threshold_dollars = v;
          if (path === 'topup') state.billing.auto_topup.topup_dollars = v;
          if (raw > 0 && raw < BILL_MIN) setMinimumMessage(settingsText("fm_billing_minimum", "Minimum auto top-up values are {amount}.", {amount:window.PlatformCommerce.credit(BILL_MIN)}), true);
          else setMinimumMessage('', false);
          setEnabledUI(!!state.billing.auto_topup.enabled);
          syncSummary();
          updatePrimaryCta();
        });
        inputEl.addEventListener('blur', ()=>{
          const before = safeInt(inputEl.value, 0);
          const v = clampMoney(inputEl.value, BILL_MIN);
          inputEl.value = String(v);
          if (path === 'threshold') state.billing.auto_topup.threshold_dollars = v;
          if (path === 'topup') state.billing.auto_topup.topup_dollars = v;
          if (before > 0 && before < BILL_MIN) setMinimumMessage(settingsText('fm_billing_minimum_adjusted','We updated that value to the {amount} minimum.',{amount:window.PlatformCommerce.credit(BILL_MIN)}), true);
          else setMinimumMessage('', false);
          setEnabledUI(!!state.billing.auto_topup.enabled);
          syncSummary();
          updatePrimaryCta();
        });
      }
      wireMoneyInput(elTh, 'threshold');
      wireMoneyInput(elAmt, 'topup');
      function stepAdjust(inputEl, delta){
        const cur = clampMoney(inputEl?.value ?? BILL_MIN, BILL_MIN);
        const next = Math.max(BILL_MIN, cur + delta);
        if (inputEl) inputEl.value = String(next);
        if (inputEl === elTh) state.billing.auto_topup.threshold_dollars = next;
        if (inputEl === elAmt) state.billing.auto_topup.topup_dollars = next;
        setMinimumMessage('', false);
        setEnabledUI(!!state.billing.auto_topup.enabled);
        syncSummary();
        updatePrimaryCta();
      }
      if (btnThMinus && !btnThMinus.__wired){
        btnThMinus.__wired = true;
        btnThMinus.addEventListener('click', ()=>stepAdjust(elTh, -BILL_STEP));
      }
      if (btnThPlus && !btnThPlus.__wired){
        btnThPlus.__wired = true;
        btnThPlus.addEventListener('click', ()=>stepAdjust(elTh, +BILL_STEP));
      }
      if (btnAmtMinus && !btnAmtMinus.__wired){
        btnAmtMinus.__wired = true;
        btnAmtMinus.addEventListener('click', ()=>stepAdjust(elAmt, -BILL_STEP));
      }
      if (btnAmtPlus && !btnAmtPlus.__wired){
        btnAmtPlus.__wired = true;
        btnAmtPlus.addEventListener('click', ()=>stepAdjust(elAmt, +BILL_STEP));
      }
      // Save / Add Card behavior
      if (blSave && !blSave.__wired){
        blSave.__wired = true;
        blSave.addEventListener('click', async ()=>{
          const mode = blSave.dataset.mode || (hasPM ? 'save_only' : 'save_then_card');
          const v = readUIValues();
          const dirty = isDirty();
          if (hasPM){
            if (blStatus) blStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
            const ret = await billingSaveAutoTopup({
              enabled: v.enabled,
              threshold_dollars: v.th,
              topup_dollars: v.amt
            });
            if (!ret.ok){
              if (blStatus) blStatus.textContent = '';
              showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), ret.error || '-', false);
              return;
            }
            renderBilling._base = { enabled: v.enabled, th: v.th, amt: v.amt, _orgId: state.id };
            updateCreditFitSummary();
            state.billing.auto_topup.enabled = v.enabled;
            state.billing.auto_topup.threshold_dollars = v.th;
            state.billing.auto_topup.topup_dollars = v.amt;
            setMinimumMessage('', false);
            showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_4a5cad1d224566","Auto top-up settings updated.") ?? "Auto top-up settings updated."), true);
            H.loaded = false; H.lastLoadMs = 0;
            void loadHistory(true);
            updatePrimaryCta();
            return;
          }
          blSave.disabled = true;
          try{
            if (dirty){
              if (blStatus) blStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
              const ret = await billingSaveAutoTopup({
                enabled: v.enabled,
                threshold_dollars: v.th,
                topup_dollars: v.amt
              });
                if (!ret.ok){
                if (blStatus) blStatus.textContent = '';
                showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), ret.error || '-', false);
                return;
              }
              renderBilling._base = { enabled: v.enabled, th: v.th, amt: v.amt, _orgId: state.id };
            updateCreditFitSummary();
              state.billing.auto_topup.enabled = v.enabled;
              state.billing.auto_topup.threshold_dollars = v.th;
              state.billing.auto_topup.topup_dollars = v.amt;
              setMinimumMessage('', false);
              showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_61d795f6f63b2a","Settings saved. Add a card to use auto top-up.") ?? "Settings saved. Add a card to use auto top-up."), true);
            }
            if (blStatus) blStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_f38ed31a3188b8","Opening Stripe card setup...") ?? "Opening Stripe card setup...");
            const start = await billingStartSetup();
            if (!start.ok){
              if (blStatus) blStatus.textContent = '';
              showToast((globalThis.PlatformLanguage?.text("settings","m_daf33a38858624","Failed") ?? "Failed"), start.error || 'Could not start card setup', false);
              return;
            }
            if (blStatus) blStatus.textContent = '';
            window.location.href = start.url;
          } finally {
            blSave.disabled = false;
            updatePrimaryCta();
          }
        });
      }
      // Reload
      if (blReload && !blReload.__wired){
        blReload.__wired = true;
        blReload.addEventListener('click', async ()=>{
          if (blStatus) blStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_7b5f5734f30c8b","Reloading...") ?? "Reloading...");
          const o = await fetchOrg();
          if (!o){
            if (blStatus) blStatus.textContent = '';
            showToast((globalThis.PlatformLanguage?.text("settings","m_7e55f5dd31b9fd","Reload failed") ?? "Reload failed"), (globalThis.PlatformLanguage?.text("settings","m_29a28f25a3fdcd","Could not fetch billing settings.") ?? "Could not fetch billing settings."), false);
            return;
          }
          state = o;
          const en = !!state.billing?.auto_topup?.enabled;
          const tth = clampMoney(state.billing?.auto_topup?.threshold_dollars ?? BILL_MIN, BILL_MIN);
          const taa = clampMoney(state.billing?.auto_topup?.topup_dollars ?? BILL_MIN, BILL_MIN);
          renderBilling._base = { enabled: en, th: tth, amt: taa, _orgId: state.id };
          if (blStatus) blStatus.textContent = '';
          showToast((globalThis.PlatformLanguage?.text("settings","m_1c5bcbffd3fe03","Reloaded") ?? "Reloaded"), (globalThis.PlatformLanguage?.text("settings","m_73297160440929","Billing settings refreshed.") ?? "Billing settings refreshed."), true);
          H.loaded = false; H.lastLoadMs = 0;
          void loadHistory(true);
          // Invalidate statement cache for current month and reload
          const curKey = msCacheKey(msState.month, msState.year);
          delete msState.cache[curKey];
          void msLoadMonth(msState.month, msState.year, true);
          renderBilling();
        });
      }
      updateCreditFitSummary();
      // ---------- RIGHT SIDE: Billing History ----------
      const bhList = canPlatformBilling ? null : $('#bhList', paneBilling);
      const bhStatus = $('#bhStatus', paneBilling);
      const bhReload = $('#bhReload', paneBilling);
      if (!renderBilling.__css_patched){
        renderBilling.__css_patched = true;
        const style = document.createElement('style');
        style.textContent = `
          .bh-head{ grid-template-columns: 86px 1fr minmax(0, max-content) !important; }
          .bh-row{ grid-template-columns: 86px 1fr minmax(0, max-content) !important; }
          .bh-balance{ display:none !important; }
          @media (max-width: 820px){
            .bh-head{ display:none !important; }
            .bh-row{ grid-template-columns:minmax(58px,.7fr) minmax(0,1.5fr) minmax(68px,.8fr) !important; }
            .bh-balance{ display:none !important; }
          }
        `;
        document.head.appendChild(style);
      }
      function fmtDateParts(tsUtc){
        const d = new Date(tsUtc);
        if (!isFinite(d.getTime())) return { d:'', t:'' };
        const date = d.toLocaleDateString(companyFormatLocale(), { month:'short', day:'numeric' });
        const time = d.toLocaleTimeString(companyFormatLocale(), { hour:'numeric', minute:'2-digit' });
        return { d: date, t: time };
      }
      function nInt(v){
        const x = parseInt(String(v ?? '').replace(/[^\d\-]/g,''), 10);
        return Number.isFinite(x) ? x : null;
      }
      function normalizeReason(r){
        return String(r || '').toLowerCase().trim();
      }
      function pickByEmail(meta){
        if (!meta || typeof meta !== 'object') return '';
        return String(meta.by || meta.updated_by || meta.by_email || '').trim();
      }
      function isTransactionEvent(type){
        const t = normalizeReason(type);
        if (!t) return false;
        if (t === 'autotopup_success') return true;
        if (t === 'autotopup_payment_intent_failed') return true;
        return false;
      }
      function friendlyEvent(ev){
        const t = normalizeReason(ev?.type);
        const data = (ev?.data && typeof ev.data === 'object') ? ev.data : {};
        const by = pickByEmail(data);
        if (t === 'autotopup_payment_intent_failed'){
          return {
            kind: 'event',
            ts: ev.ts_utc,
            title: (globalThis.PlatformLanguage?.text("settings","m_a37e9435aa0971","Auto top-up failed") ?? "Auto top-up failed"),
            sub: by ? settingsText("fm_triggered_by_person", "Triggered by {person}", {person:by}) : settingsText("fm_payment_could_not_be_processed", "Payment could not be processed"),
            amountTxt: ''
          };
        }
        if (t === 'autotopup_success'){
          const topup = msMoney(data.topup_dollars);
          return {
            kind: 'event',
            ts: ev.ts_utc,
            title: (globalThis.PlatformLanguage?.text("settings","m_65a3284ee46864","Auto top-up completed") ?? "Auto top-up completed"),
            sub: by ? settingsText("fm_triggered_by_person", "Triggered by {person}", {person:by}) : settingsText("fm_payment_processed", "Payment processed"),
            amountTxt: (topup > 0 ? `+${window.PlatformCommerce.credit(topup)}` : '')
          };
        }
        return null;
      }
      function friendlyLedger(row){
        const ts = row?.ts || null;
        const r = normalizeReason(row?.reason);
        const delta = msMoney(row?.delta);
        const meta = (row?.meta && typeof row.meta === 'object') ? row.meta : {};
        if (!ts || !Number.isFinite(delta) || !r) return null;
        const isPayment =
          r.indexOf('stripe_checkout_paid') === 0 ||
          r.indexOf('stripe_checkout_paid_return') === 0 ||
          r.indexOf('stripe_auto_topup') === 0 ||
          r.indexOf('stripe') === 0;
        const isPromo = (r === 'coupon_redeem');
        const isCancellationRefund = (r === 'cancellation_refund');
        const isExpeditePromiseRefund = (r === 'firstmeasure_expedite_missed_promise_refund');
        const isOrder = (r === 'order_submitted');
        const isAdditionalStructure = msIsAdditionalStructureLedger(row);
        if (!isPayment && !isPromo && !isCancellationRefund && !isOrder && !isAdditionalStructure && delta === 0) return null;
        let title = settingsText("fm_payment", "Payment");
        let sub = '';
        if (isOrder){
          title = settingsText("fm_report_ordered", "Report ordered");
          const address = String(meta.address || '').trim();
          const projectType = String(meta.project_type || '').trim();
          const reportMode = String(meta.report_mode || '').trim();
          const by = String(row?.applied_for_user_email || row?.by_email || '').trim();
          if (address) sub = address;
          if (projectType) sub = sub ? `${sub} - ${billingDomainLabel(projectType)}` : billingDomainLabel(projectType);
          if (reportMode) sub = sub ? `${sub} - ${billingDomainLabel(reportMode)}` : billingDomainLabel(reportMode);
          if (by) sub = sub ? `${sub} - ${settingsText("fm_ordered_by_person", "Ordered by {person}", {person:by})}` : settingsText("fm_ordered_by_person", "Ordered by {person}", {person:by});
        } else if (isPayment){
          title = settingsText("fm_payment_received", "Payment received");
          const cents = nInt(row?.amount_total);
          if (cents != null && cents > 0) sub = settingsText("fm_charged_amount", "Charged {amount}", {amount:window.PlatformCommerce.credit(cents / 100)});
          const sid = row?.session_id ? String(row.session_id) : '';
          if (sid) sub = sub ? `${sub} - ${settingsText("fm_ref_reference", "Ref {reference}", {reference:sid.slice(-8)})}` : settingsText("fm_ref_reference", "Ref {reference}", {reference:sid.slice(-8)});
          const by = row?.by_email ? String(row.by_email) : '';
          if (by) sub = sub ? `${sub} - ${settingsText("fm_triggered_by_person", "Triggered by {person}", {person:by})}` : settingsText("fm_triggered_by_person", "Triggered by {person}", {person:by});
        } else if (isPromo){
          title = settingsText("fm_promo_credit_applied", "Promo credit applied");
          sub = settingsText("fm_coupon_credit_added", "Coupon credit added");
        } else if (isCancellationRefund){
          title = settingsText("fm_cancellation_refund", "Cancellation refund");
          const address = String(meta.address || '').trim();
          const by = String(meta.cancelled_by_name || meta.cancelled_by_email || row?.by_email || '').trim();
          if (address) sub = address;
          if (by) sub = sub ? `${sub} - ${settingsText("fm_handled_by_person", "Handled by {person}", {person:by})}` : settingsText("fm_handled_by_person", "Handled by {person}", {person:by});
        } else if (isExpeditePromiseRefund){
          title = settingsText("fm_expedite_refund", "Expedite refund");
          const address = String(meta.address || '').trim();
          const due = String(meta.due_at || '').trim();
          if (address) sub = address;
          if (due) sub = sub ? `${sub} - ${settingsText("fm_missed_promised_delivery_window", "Missed promised delivery window")}` : settingsText("fm_missed_promised_delivery_window", "Missed promised delivery window");
        } else if (isAdditionalStructure){
          title = msLedgerTitle(row);
          sub = msLedgerSub(row);
        } else {
          title = msLedgerTitle(row);
          sub = msLedgerSub(row);
        }
        const amountTxt = msLedgerAmountText(row);
        return {
          kind: 'ledger',
          ts,
          title,
          sub,
          amountTxt,
          _delta: delta,
          _reason: msLedgerReasonLabel(row)
        };
      }
      function renderHistory(){
        if (!bhList) return;
        const items = [];
        const eventItems = [];
        for (const e of (Array.isArray(H.events) ? H.events : [])){
          if (!isTransactionEvent(e?.type)) continue;
          const it = friendlyEvent(e);
          if (!it) continue;
          eventItems.push({ ...it, _evType: normalizeReason(e?.type) });
        }
        const ledgerItems = [];
        for (const l of (Array.isArray(H.ledger) ? H.ledger : [])){
          const it = friendlyLedger(l);
          if (!it) continue;
          ledgerItems.push(it);
        }
        const parseTs = (s)=> (Date.parse(s || '') || 0);
        const ledgerUsed = new Set();
        const autoEvents = eventItems.filter(e => e._evType === 'autotopup_success');
        for (const ev of autoEvents){
          const evT = parseTs(ev.ts);
          let bestIdx = -1;
          let bestDist = Infinity;
          for (let i=0; i<ledgerItems.length; i++){
            if (ledgerUsed.has(i)) continue;
            const li = ledgerItems[i];
            if (li._reason !== 'stripe_auto_topup') continue;
            const lt = parseTs(li.ts);
            const dist = Math.abs(lt - evT);
            if (dist > 90*1000) continue;
            if (dist < bestDist){
              bestDist = dist;
              bestIdx = i;
            }
          }
          if (bestIdx >= 0){
            const li = ledgerItems[bestIdx];
            ledgerUsed.add(bestIdx);
            const extra = (li.sub || '').trim();
            if (extra){
              if (!ev.sub) ev.sub = extra;
              else if (ev.sub.indexOf(extra) === -1) ev.sub = ev.sub + ' - ' + extra;
            }
          }
        }
        items.push(...eventItems);
        ledgerItems.forEach((li, idx)=>{
          if (ledgerUsed.has(idx)) return;
          items.push(li);
        });
        items.sort((a,b)=> (parseTs(b.ts) - parseTs(a.ts)));
        const top = items.slice(0, 200);
        if (!top.length){
          bhList.innerHTML = `<div class="bh-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_43db26b822fbe4","No billing transactions yet.") ?? "No billing transactions yet.")}</div>`;
          return;
        }
        const head = `
          <div class="bh-head">
            <div>${(globalThis.PlatformLanguage?.htmlText("settings","m_493159f7771ebc","When") ?? "When")}</div>
            <div>${(globalThis.PlatformLanguage?.htmlText("settings","m_086faf6834e434","What happened") ?? "What happened")}</div>
            <div style="text-align:right;">${(globalThis.PlatformLanguage?.htmlText("settings","m_2b8c3448fa87a1","Amount") ?? "Amount")}</div>
          </div>
        `;
        const rows = top.map(it=>{
          const { d, t } = fmtDateParts(it.ts);
          const amt = it.amountTxt || '-';
          const isNeg = amt.startsWith('-');
          const isPos = amt.startsWith('+');
          return `
            <div class="bh-row">
              <div class="bh-left">
                <div class="bh-date">${escapeHtml(d)}</div>
                <div class="bh-time">${escapeHtml(t)}</div>
              </div>
              <div class="bh-mid">
                <div class="bh-title">${escapeHtml(it.title || (globalThis.PlatformLanguage?.text("settings","m_4cc5cb196a5279","Update") ?? "Update"))}</div>
                ${it.sub ? `<div class="bh-subline">${escapeHtml(it.sub)}</div>` : ``}
              </div>
              <div class="bh-delta ${isNeg ? 'neg' : (isPos ? 'pos' : '')}">${escapeHtml(amt)}</div>
            </div>
          `;
        }).join('');
        bhList.innerHTML = head + rows;
      }
      async function loadHistory(force){
        if (!bhList) return;
        const now = Date.now();
        const stale = (now - (H.lastLoadMs || 0)) > 30_000;
        if (!force && H.loaded && !stale){
          renderHistory();
          return;
        }
        if (H.loading) return;
        H.loading = true;
        if (bhStatus) bhStatus.textContent = '';
        bhList.innerHTML = `<div class="bh-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_cf106559e52254","Loading...") ?? "Loading...")}</div>`;
        const ret = await billingFetchHistory(200);
        H.loading = false;
        if (!ret.ok){
          H.loaded = false;
          bhList.innerHTML = `<div class="bh-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_2b9269536ebac8","Could not load billing history.") ?? "Could not load billing history.")}</div>`;
          return;
        }
        H.events = ret.events || [];
        H.ledger = ret.ledger || [];
        H.loaded = true;
        H.lastLoadMs = Date.now();
        renderHistory();
      }
      if (bhReload && !bhReload.__wired){
        bhReload.__wired = true;
        bhReload.addEventListener('click', ()=>loadHistory(true));
      }
      void loadHistory(false);
      // ---------- MONTHLY STATEMENT wiring ----------
      if (!canPlatformBilling) {
        wireStatementControls();
        void msLoadMonth(msState.month, msState.year, false);
      }
    }
    // **** Company bindings ----
    if (canCompany) {
      const csName = $('#csName', paneCompany);
      const csPrimary = $('#csPrimary', paneCompany);
      const csSecondary = $('#csSecondary', paneCompany);
      const csPrimaryHex = $('#csPrimaryHex', paneCompany);
      const csSecondaryHex = $('#csSecondaryHex', paneCompany);
      const csPrimaryChip = $('#csPrimaryChip', paneCompany);
      const csSecondaryChip = $('#csSecondaryChip', paneCompany);
      const csLogoFile = $('#csLogoFile', paneCompany);
      const csStatus = $('#csStatus', paneCompany);
      const csCompanyEmail = $('#csCompanyEmail', paneCompany);
      const csCompanyPhone = $('#csCompanyPhone', paneCompany);
      const csCompanyAddress1 = $('#csCompanyAddress1', paneCompany);
      const csCompanyAddress2 = $('#csCompanyAddress2', paneCompany);
      const csCompanyCity = $('#csCompanyCity', paneCompany);
      const csCompanyState = $('#csCompanyState', paneCompany);
      const csCompanyPostalCode = $('#csCompanyPostalCode', paneCompany);
      const csCompanyCountry = $('#csCompanyCountry', paneCompany);
      const csPaletteStrip = $('#csPaletteStrip', paneCompany);
      const csLogoBackground = $('#csLogoBackground', paneCompany);
      const csLogoBackgroundHex = $('#csLogoBackgroundHex', paneCompany);
      const csAlternateLogoFiles = $('#csAlternateLogoFiles', paneCompany);
      const csAlternateLogoList = $('#csAlternateLogoList', paneCompany);
      const readBusinessAddressInputs = () => !companyBusinessAddress ? organizationBusinessAddressFromState() : normalizeOrganizationBusinessAddress({
        address1: csCompanyAddress1?.value,
        address2: csCompanyAddress2?.value,
        city: csCompanyCity?.value,
        state: csCompanyState?.value,
        postal_code: csCompanyPostalCode?.value,
        country: csCompanyCountry?.value || 'US'
      });
      const brandRoot = paneCompany.querySelector('[data-brandkit-root="cs"]');
      let brandSaveTimer = 0;
      let brandSaveQueue = Promise.resolve();
      const scheduleBrandSave = () => {
        clearTimeout(brandSaveTimer);
        // FM-324: no "Saving" line; it opened above the form and pushed it down.
        csStatus.textContent = '';
        brandSaveTimer = window.setTimeout(() => {
          const snapshot = {
            name:state.name, primary:state.primary, secondary:state.secondary,
            palette:[...state.palette], ...(companyFontsEnabled ? { font_family:state.font_family || 'Montserrat', title_font:state.title_font || '' } : {}),
            logo_display:{ ...state.logo_display },
            company_email:state.company_email, company_phone:state.company_phone,
            company_address:state.company_address, company_business_address:state.company_business_address,
            report_preferences:state.report_preferences
          };
          brandSaveQueue = brandSaveQueue.catch(() => {}).then(() => saveOrg(snapshot)).then((result) => {
            if (!result.ok) throw new Error(result.error || settingsText("fm_could_not_save_branding", "Could not save branding."));
            csStatus.textContent = '';
            showToast(settingsText("fm_branding", "Branding"),settingsText("fm_changes_saved_automatically", "Changes saved automatically."),true);
          }).catch((error) => {
            csStatus.textContent = error?.message || settingsText("fm_could_not_save_branding", "Could not save branding.");
            showToast((globalThis.PlatformLanguage?.text("settings","branding_save_failed_title","Branding save failed") ?? "Branding save failed"), csStatus.textContent, false);
          });
        }, 400);
      };
      brandRoot?.addEventListener('input', (event) => {
        const id = event.target?.id || '';
        if (id === 'csBrandFont') state.font_family = event.target.value;
        if (['csPrimaryHex','csSecondaryHex'].includes(id) && event.target.value.length !== 6) return;
        if (id === 'csLogoBackgroundHex' && event.target.value.length !== 7) return;
        if (['csPrimary','csSecondary','csPrimaryHex','csSecondaryHex','csLogoBackground','csLogoBackgroundHex'].includes(id)) scheduleBrandSave();
      });
      brandRoot?.addEventListener('change', (event) => {
        if (event.target?.id === 'csBrandFont') { state.font_family = event.target.value; scheduleBrandSave(); }
        if (event.target?.id === 'csTitleFont') {state.title_font=event.target.value;scheduleBrandSave();}
        if (event.target?.matches?.('[data-palette-direct], input[name="csLogoShape"]')) scheduleBrandSave();
      });
      function wireHexChip(chip, input){
        if (!chip || !input) return;
        chip.addEventListener('click', (e)=>{
          if (e.target === input) return;
          input.focus();
          input.select();
        });
      }
      wireHexChip(csPrimaryChip, csPrimaryHex);
      wireHexChip(csSecondaryChip, csSecondaryHex);
      if(csName) csName.addEventListener('input', ()=>{
        state.name = csName.value;
        persistTheme();
      });
      if (csCompanyEmail) csCompanyEmail.addEventListener('input', ()=>{
        state.company_email = String(csCompanyEmail.value || '').trim();
      });
      if (csCompanyPhone) {
        csCompanyPhone.addEventListener('input', ()=>{
          // Until the phone input is attached (or if it cannot load), a US or Canadian company keeps (555) 123-4567.
          if (!csCompanyPhone.__fmPhone && ['US', 'CA'].includes(state.country)) csCompanyPhone.value = formatPhoneUS(csCompanyPhone.value);
          state.company_phone = companyPhoneValue(csCompanyPhone);
        });
      }
      [csCompanyAddress1, csCompanyAddress2, csCompanyCity, csCompanyState, csCompanyPostalCode, csCompanyCountry].filter(Boolean).forEach((input) => {
        input.addEventListener('input', () => {
          if (input === csCompanyCountry) input.value = String(input.value || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
          state.company_business_address = readBusinessAddressInputs();
          state.company_address = formatOrganizationBusinessAddress(state.company_business_address);
        });
      });
      function setPickersFromHexInputs(){
        const p = ('#' + String(csPrimaryHex.value||'').toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,6));
        const s = ('#' + String(csSecondaryHex.value||'').toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,6));
        if (/^#[0-9A-F]{6}$/.test(p)) csPrimary.value = p;
        if (/^#[0-9A-F]{6}$/.test(s)) csSecondary.value = s;
      }
      function onHexTyping(which){
        const el = which === 'p' ? csPrimaryHex : csSecondaryHex;
        el.value = String(el.value||'').toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,6);
        setPickersFromHexInputs();
        if (el.value.length === 6){
          if (which === 'p') state.primary = csPrimary.value;
          else state.secondary = csSecondary.value;
          state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
          applyCssVars(state.primary, state.secondary);
          persistTheme();
          renderBrandPalette();
        }
      }
      if(csPrimary) csPrimary.addEventListener('input', ()=>{
        csPrimaryHex.value = clampHex(csPrimary.value, DEFAULT_PRIMARY).slice(1);
        state.primary = csPrimary.value;
        state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
        applyCssVars(state.primary, state.secondary);
        persistTheme();
        renderBrandPalette();
      });
      if(csSecondary) csSecondary.addEventListener('input', ()=>{
        csSecondaryHex.value = clampHex(csSecondary.value, DEFAULT_SECONDARY).slice(1);
        state.secondary = csSecondary.value;
        state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
        applyCssVars(state.primary, state.secondary);
        persistTheme();
        renderBrandPalette();
      });
      if(csPrimaryHex) csPrimaryHex.addEventListener('input', ()=>onHexTyping('p'));
      if(csSecondaryHex) csSecondaryHex.addEventListener('input', ()=>onHexTyping('s'));
      csPaletteStrip?.addEventListener('change', (event)=>{
        const input = event.target?.closest?.('[data-palette-direct]');
        if (!input) return;
        const index = Number(input.dataset.paletteDirect);
        const color = clampHex(input.value, state.palette[index]);
        if (index === 0) {
          state.primary = color;
          if (csPrimary) csPrimary.value = color;
          if (csPrimaryHex) csPrimaryHex.value = color.slice(1);
        } else if (index === 1) {
          state.secondary = color;
          if (csSecondary) csSecondary.value = color;
          if (csSecondaryHex) csSecondaryHex.value = color.slice(1);
        } else {
          state.palette[index] = color;
        }
        state.palette = normalizeBrandPalette(state.palette, state.primary, state.secondary);
        applyCssVars(state.primary, state.secondary);
        persistTheme();
        renderBrandPalette();
      });
      const setLogoBackground = (value)=>{
        state.logo_display = normalizeLogoDisplay({ ...state.logo_display, background_color:value });
        renderLogoAppearance();
      };
      csLogoBackground?.addEventListener('input', ()=>setLogoBackground(csLogoBackground.value));
      csLogoBackgroundHex?.addEventListener('input', ()=>{
        const value = String(csLogoBackgroundHex.value || '').toUpperCase().replace(/[^0-9A-F]/g,'').slice(0,6);
        csLogoBackgroundHex.value = value ? `#${value}` : '';
        if (value.length === 6) setLogoBackground(`#${value}`);
      });
      paneCompany.querySelectorAll('input[name="csLogoShape"]').forEach((input)=>{
        input.addEventListener('change', ()=>{
          if (!input.checked) return;
          state.logo_display = window.PlatformBrandKit.selectShape(state.logo_display,input.value);
          renderLogoAppearance();
        });
      });
      const renderAlternateLogos = (items=[])=>{
        window.PlatformBrandKit.renderAlternates(paneCompany, 'cs', items, {orgId:currentOrgId(),primary:state.logo,
          onSelect:async(logo)=>{
            brandSaveQueue=brandSaveQueue.catch(()=>{}).then(()=>window.PlatformBrandKit.saveLogo(currentOrgId(),currentBranchId(),logo.src,logo.media_id));
            await brandSaveQueue;state.logo=logo.src;lastSidebarLogoKey=null;lastPreviewLogoKey=null;
            renderCompany({writeInputs:false,forceLogo:true});renderAlternateLogos(items);
            showToast(settingsText("fm_branding", "Branding"),settingsText("fm_primary_logo_saved_automatically", "Primary logo saved automatically."),true);
          },onError:(error)=>showToast(settingsText("fm_branding", "Branding"),error?.message || settingsText("fm_could_not_change_primary_logo", "Could not change primary logo."),false)
        });
      };
      const loadAlternateLogos = async ()=>{
        if (!csAlternateLogoList || !window.PlatformAPI?.brandingMedia?.list || !currentOrgId()) return;
        csAlternateLogoList.innerHTML = `<span class="alternate-logo-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_23a4b0d6924747","Loading logos...") ?? "Loading logos...")}</span>`;
        try {
          const result = await window.PlatformAPI.brandingMedia.list(currentOrgId(), { imageOnly:true });
          renderAlternateLogos(Array.isArray(result?.media) ? result.media : []);
        } catch(e) {
          csAlternateLogoList.innerHTML = `<span class="alternate-logo-empty">${(globalThis.PlatformLanguage?.htmlText("settings","m_1d7fbbb2b69c1a","Could not load alternate logos.") ?? "Could not load alternate logos.")}</span>`;
        }
      };
      csAlternateLogoFiles?.addEventListener('change', async ()=>{
        const files = Array.from(csAlternateLogoFiles.files || []).filter((file)=>String(file.type || '').toLowerCase().startsWith('image/'));
        if (!files.length) return;
        if (!window.PlatformAPI?.brandingMedia?.upload || !currentOrgId()) {
          showToast((globalThis.PlatformLanguage?.text("settings","m_920aa9d1b0216a","Upload unavailable") ?? "Upload unavailable"), (globalThis.PlatformLanguage?.text("settings","m_c8b608a944e9e5","Alternate logo storage is not available.") ?? "Alternate logo storage is not available."), false);
          return;
        }
        csAlternateLogoList.innerHTML = `<span class="alternate-logo-empty">${(globalThis.PlatformLanguage?.htmlText('settings','logos_uploading',"Uploading {count, plural, one {# logo} other {# logos}}…",{count:files.length}) ?? String(files.length))}</span>`;
        try {
          for (const file of files) {
            await window.PlatformAPI.brandingMedia.upload(currentOrgId(), file, {
              slot:'alternate_logo',
              purpose:'alternate_logo',
              thumbnails:true,
              compression:{ quality:.92, max_width:2400, max_height:2400 },
              metadata:{
                label:file.name || 'Alternate logo',
                source:'company_settings'
              }
            });
          }
          csAlternateLogoFiles.value = '';
          await loadAlternateLogos();
          showToast((globalThis.PlatformLanguage?.text("settings","m_fcd3da9c6d7e76","Alternate logos added") ?? "Alternate logos added"), (globalThis.PlatformLanguage?.text('settings','logos_added',"{count, plural, one {# logo added to your brand library.} other {# logos added to your brand library.}}",{count:files.length}) ?? String(files.length)), true);
        } catch(e) {
          await loadAlternateLogos();
          showToast((globalThis.PlatformLanguage?.text("settings","m_eba695c553b0b3","Upload failed") ?? "Upload failed"), e?.message || 'Could not upload alternate logos.', false);
        }
      });
      void loadAlternateLogos();
      // FM-324: autosave clicks Save after each pause in typing, and a save takes
      // several requests. Run one at a time; a click during a save runs once
      // more afterwards with the fields as they are then.
      let companySaveRunning = null;
      let companySaveAgain = false;
      $('#csSave', paneCompany).addEventListener('click', ()=>{
        if (companySaveRunning) { companySaveAgain = true; return; }
        companySaveRunning = (async ()=>{
          try { do { companySaveAgain = false; await saveCompanyFields(); } while (companySaveAgain); }
          finally { companySaveRunning = null; }
        })();
      });
      async function saveCompanyFields(){
        // FM-324: autosave runs this after each pause in typing; a "Saving..."
        // line here opened above the form and pushed it down while it ran.
        const toSaveName = String(csName.value || '').trim();
        state.primary = csPrimary.value;
        state.secondary = csSecondary.value;
        if (companyFontsEnabled) state.font_family = $('#csBrandFont', paneCompany)?.value || state.font_family || 'Montserrat';
        state.company_email = String(csCompanyEmail?.value || '').trim();
        state.company_phone = companyPhoneValue(csCompanyPhone);
        state.company_business_address = readBusinessAddressInputs();
        state.company_address = formatOrganizationBusinessAddress(state.company_business_address);
        if ($('#csMeasurementSystem', paneCompany)) state.report_preferences = { ...(state.report_preferences || {}), measurement_system: $('#csMeasurementSystem', paneCompany).value, report_language: $('#csReportLanguage', paneCompany).value };
        const ret = await saveOrg({
          report_preferences: state.report_preferences,
          name: toSaveName,
          primary: state.primary,
          secondary: state.secondary,
          ...(companyFontsEnabled ? { font_family:state.font_family, title_font:state.title_font || '' } : {}),
          ...(extendedPalette ? { palette: state.palette } : {}),
          ...(advancedLogos ? { logo_display: state.logo_display } : {}),
          company_email: state.company_email,
          company_phone: state.company_phone,
          ...(companyBusinessAddress ? { company_address: state.company_address, company_business_address: state.company_business_address } : {})
        });
        if (!ret.ok){
          csStatus.textContent = '';
          showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), ret.error || '-', false);
          return;
        }
        const previousLocale = window.PlatformLanguage?.context?.().locale;
        await window.PlatformLanguage?.refresh?.();
        if (previousLocale !== window.PlatformLanguage?.context?.().locale) window.location.reload();
        // FM-324: the fields stay as typed. Writing the saved (trimmed, by now
        // older) values back deleted whatever was typed while the save ran.
        state.name = csName.value;
        csStatus.textContent = '';
        renderCompany({ writeInputs:false, forceLogo:false });
        showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_643fb7cf94f255","Company updated.") ?? "Company updated."), true);
      }
      if(csLogoFile) csLogoFile.addEventListener('change', async ()=>{
        const f = csLogoFile.files && csLogoFile.files[0];
        if (!f) return;
        try{
          const url = URL.createObjectURL(f);
          lastPreviewLogoKey = null;
          paneCompany.querySelectorAll('[data-company-logo-preview]').forEach((img)=>setImgSmart(img, url, { forceBust:false }));
        }catch(e){}
        csStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_40964f24a07fe1","Uploading logo...") ?? "Uploading logo...");
        const up = await uploadLogo(f);
        if (!up.ok){
          csStatus.textContent = '';
          showToast((globalThis.PlatformLanguage?.text("settings","m_7141cb6eaac657","Logo upload failed") ?? "Logo upload failed"), up.error || '-', false);
          return;
        }
        state.logo = up.logo || null;
        csStatus.textContent = '';
        lastSidebarLogoKey = null;
        lastPreviewLogoKey = null;
        renderCompany({ writeInputs:false, forceLogo:true });
        showToast((globalThis.PlatformLanguage?.text("settings","m_c6c7eed729ff3b","Logo updated") ?? "Logo updated"), (globalThis.PlatformLanguage?.text("settings","m_ceff1646327934","Saved to your company profile.") ?? "Saved to your company profile."), true);
      });
    }
    // **** Reports bindings ----
    if (canReports && paneReports) {
      const rpStatus = $('#rpStatus', paneReports);
      const rRes = $('#rpReset', paneReports);
      if(rRes) {
        rRes.addEventListener('click', ()=>{
          state.report_general = mergeGeneralReportSettings(null);
          state.report_customer = mergeCustomerReportSettings(null);
          renderReports();
          showToast((globalThis.PlatformLanguage?.text("settings","m_700e5596b375de","Reset") ?? "Reset"), (globalThis.PlatformLanguage?.text("settings","m_72e0c5ac6b1649","Report settings reset (not saved yet).") ?? "Report settings reset (not saved yet)."), true);
        });
      }
      const rSav = $('#rpSave', paneReports);
      if(rSav) {
        rSav.addEventListener('click', async ()=>{
          rpStatus.textContent = (globalThis.PlatformLanguage?.text("settings","m_b82c4e12389843","Saving...") ?? "Saving...");
          const ret = await saveReportSettings({ general: state.report_general, customer: state.report_customer, pitch_notation: state.report_preferences?.pitch_notation });
          if (!ret.ok){
            rpStatus.textContent = '';
            showToast((globalThis.PlatformLanguage?.text("settings","m_c8b7bd7ca69f49","Save failed") ?? "Save failed"), ret.error || '-', false);
            return;
          }
          rpStatus.textContent = '';
          showToast((globalThis.PlatformLanguage?.text("settings","m_4bb4688766e904","Saved") ?? "Saved"), (globalThis.PlatformLanguage?.text("settings","m_1f054a814a97bb","Report defaults updated.") ?? "Report defaults updated."), true);
          const o = await fetchOrg();
          if (o){
            state = o;
            renderCompany({ writeInputs:true, forceLogo:false });
            renderReports();
            if (canBilling) renderBilling();
          }
        });
      }
    }
    // **** Boot: cached -> server ----
    (async ()=>{
      const cached = readCachedTheme();
      const bootTheme = currentThemeSnapshot() || cached;
      if (bootTheme){
        state.logo = (bootTheme.logo ?? null);
        state.primary = (bootTheme.primary || bootTheme.accent || DEFAULT_PRIMARY);
        state.secondary = (bootTheme.secondary || DEFAULT_SECONDARY);
        renderCompany({ writeInputs:true, forceLogo:false });
      } else {
        renderCompany({ writeInputs:true, forceLogo:false, publish:false });
      }
      if (canCompany || canReports || canBilling) {
        try{
          const url = new URL(window.location.href);
          const sessionId = url.searchParams.get('session_id');
          const setup = url.searchParams.get('setup');
          if (setup === '1' && sessionId) {
            await postAction('billing_autotopup_setup_finish', { session_id: sessionId });
            window.Portal?.navigation?.replace?.({ setup:null, session_id:null }, { source:'billing-setup-return' });
          }
        }catch(e){}
        const o = await fetchOrg();
        if (o){
          state = o;
          renderCompany({ writeInputs:true, forceLogo:false });
        } else {
          state.report_general = mergeGeneralReportSettings(state.report_general);
          state.report_customer = mergeCustomerReportSettings(state.report_customer);
        }
      } else {
        state.report_general = mergeGeneralReportSettings(state.report_general);
        state.report_customer = mergeCustomerReportSettings(state.report_customer);
      }
      if (canReports) renderReports();
      if (canMySettings && activeTab === 'my_settings') renderMySettings();
      if (activeTab === 'app_download') window.FirstMeasureAppDownload?.mount($('#csPaneAppDownload',panel), {orgId:currentOrgId()});
      if (activeTab === 'offline') mountOfflineSettings();
      if (canPayments && activeTab === 'money') renderMoneySettings();
      if (canDocuments && activeTab === 'documents') renderDocumentSettings();
      if (canCallWorkflows && activeTab === 'calls') renderCallsSettings();
      if (canContacts && activeTab === 'contacts') renderContactsSettings();
      if (canCompany && activeTab === 'connections') renderConnectionsSettings();
      if (canFeed && activeTab === 'feed') void renderFeedSettings();
      if (canEquipment && activeTab === 'equipment') renderEquipmentSettings();
      if (canAssistant && activeTab === 'assistant') renderAssistantSettings();
      if (activeTab === 'api_access') void renderApiAccessSettings();
      if (canComms && activeTab === 'comms') renderCommsSettings();
      if (canPayroll && activeTab === 'payroll') renderPayrollSettings();
      if (canConfiguration && activeTab === 'configuration') renderConfiguration();
      if (canScheduling && activeTab === 'scheduling') renderSchedulingSettings();
      if (canScopeTemplates && activeTab === 'project_scopes') renderScopeTemplates();
      if (canStorage && activeTab === 'storage') renderStorage();
      if (canSmsSettings && activeTab === 'sms') renderSmsSettings();
      if (canDomains && activeTab === 'domains') renderDomainsSettings();
      if (canAppFlags && activeTab === 'app_flags') renderAppFlags();
      if (canPricebook && activeTab === 'pricebook') renderPricebook();
      if (canMaterials && activeTab === 'materials') renderMaterialsSettings();
      if (canCompany && activeTab === 'automations') void renderAutomationsApp();
      if (canLeadImport && activeTab === 'lead_import') renderLeadImport();
      if (canBilling) renderBilling();
      if (activeTab === 'billing') renderPlatformBilling();
      if (activeTab === 'billing') showBillingView(readSettingsRoute().settingsView === 'storage' || viewState.billingView === 'storage' ? 'storage' : 'overview');
    })();
  }
  // --- TAB REGISTRATION & VISIBILITY CONTROL ---
  function updateSidebarVisibility() {
    const canCompany = hasPerm('manage_company_settings');
    const canFeed = hasPerm('manage_feed') && appFlag('platform', 'photos_feed');
    const canUsers   = hasPerm('manage_company_users') || hasPerm('manage_company_user_permissions');
    const canPayroll = (canCompany || hasPerm('manage_payroll')) && appFlag('apps', 'payroll');
    const canReports = hasPerm('manage_report_settings') && appFlag('apps', 'firstmeasure');
    const canBilling = hasPerm('manage_billing') && appFlag('apps', 'billing');
    const leadFlags = leadImportFlagState();
    const canPricebook = canCompany && appFlag('platform', 'pricebook');
    const canConfiguration = canCompany && appFlag('platform', 'configuration');
    const canScheduling = canCompany && appFlag('platform', 'scheduling');
    const canCrews = canCompany && appFlag('apps', 'crew');
    const canScopeFlags = canCompany;
    const canStorage = canCompany && storageLimitsEnabled();
    const canAppFlags = canCompany && window.Portal?.appFlags?.current?.()?.test_admin === true;
    const any = true; // Every authenticated user can reach harmless personal settings.
    const link = document.querySelector('.fm-link[data-tab="company_settings"]');
    if (link) link.style.display = any ? 'flex' : 'none';
  }
  window.Portal.apps.registerPortalApp({
    id: 'portal.company_settings',
    tabId: 'company_settings',
    title: (globalThis.PlatformLanguage?.text("settings","m_7d461dc7d355cc","Settings") ?? "Settings"),
    terminologyKey: 'settings.portal_tab',
    icon: 'fa-gear',
    order: 900,
    placement: 'settings',
    mount
  });
  window.addEventListener('fm:perms:updated', updateSidebarVisibility);
  window.addEventListener('fm:terminology:updated', () => {
    document.querySelectorAll('#tab_company_settings [data-settings-terminology-key]').forEach((node) => {
      const key = String(node.dataset.settingsTerminologyKey || '').trim();
      if (key) node.textContent = window.Portal?.terminology?.get?.(key, node.textContent || key) || node.textContent;
    });
  });
  // The price book's own switches (pricebook/settings.ts writes these capabilities and refreshes the app flags). The
  // price book redraws itself after a toggle, so when nothing else changed the Settings page is left as it is: the
  // price book and its assistant stay mounted.
  const PRICEBOOK_SETTING_FLAGS = [['materials','prices'],['materials','material_costs'],['materials','labor_costs'],['materials','labor_prices'],['materials','skus'],['pricebook','color_variants'],['pricebook','price_variants'],['pricebook','custom_variants']];
  function flagsWithoutPricebookSettings(flags){
    let copy;
    try { copy = JSON.parse(JSON.stringify(flags || {})); } catch (error) { return ''; }
    delete copy.loaded_at;
    Object.values(copy).forEach((section) => {
      if (!section || typeof section !== 'object' || Array.isArray(section)) return;
      PRICEBOOK_SETTING_FLAGS.forEach(([group, flag]) => {
        delete section[`${group}.${flag}`];
        const entry = section[group];
        if (Array.isArray(entry)) section[group] = entry.filter((value) => value !== flag);
        else if (entry && typeof entry === 'object') delete entry[flag];
      });
    });
    return JSON.stringify(copy);
  }
  let lastFlagsSignature = window.PlatformAPI?.appFlags?.current?.() ? flagsWithoutPricebookSettings(window.PlatformAPI.appFlags.current()) : null;
  window.addEventListener('fm:app-flags:updated', (event) => {
    const signature = flagsWithoutPricebookSettings(event?.detail);
    const onlyPricebookSettings = lastFlagsSignature !== null && signature === lastFlagsSignature;
    lastFlagsSignature = signature;
    updateSidebarVisibility();
    const panel = document.getElementById('tab_company_settings');
    if (onlyPricebookSettings && viewState.activeTab === 'pricebook' && panel?.dataset.companySettingsMounted) return;
    if (panel?.classList.contains('active')) {
      delete panel.dataset.companySettingsMounted;
      mount(panel);
    }
  });
  window.addEventListener('fm:open-storage-settings', () => {
    viewState.activeTab = 'storage';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'storage', settingsView:'', settingsEntity:'' }, { source:'open-storage-settings', ownedKeys:['tab','sub'] });
  });
  window.addEventListener('fm:open-call-workflow-settings', () => {
    viewState.activeTab = 'calls';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'calls', settingsView:'', settingsEntity:'' }, { source:'open-calls-settings', ownedKeys:['tab','sub','settingsView','settingsEntity'] });
  });
  window.addEventListener('fm:open-crm-call-workflows', () => {
    viewState.activeTab = 'calls';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'calls', settingsView:'', settingsEntity:'' }, { source:'open-calls-settings', ownedKeys:['tab','sub','settingsView','settingsEntity'] });
  });
  window.addEventListener('fm:open-channels-settings', () => {
    viewState.activeTab = 'channels';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'channels', settingsView:'', settingsEntity:'' }, { source:'open-channels-settings', ownedKeys:['tab','sub'] });
  });
  const openDocumentSettings = () => {
    viewState.activeTab = 'documents';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'documents', settingsView:'', settingsEntity:'' }, { source:'open-document-settings', ownedKeys:['tab','sub'] });
  };
  window.addEventListener('fm:open-document-settings', openDocumentSettings);
  window.addEventListener('fm:open-proposal-settings', openDocumentSettings);
  window.addEventListener('fm:open-crew-settings', () => {
    viewState.activeTab = 'people';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'people', settingsView:'groups', settingsEntity:'' }, { source:'open-crew-settings', ownedKeys:['tab','sub','settingsView'] });
  });
  window.addEventListener('fm:open-user-settings', (event) => {
    viewState.activeTab = 'people';
    window.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'people', settingsView:'users', settingsEntity:event?.detail?.userId ? `user:${event.detail.userId}` : '' }, { source:'open-user-settings', ownedKeys:['tab','sub','settingsView','settingsEntity'] });
  });
  window.addEventListener('fm:perms:updated', () => {
    const panel = document.getElementById('tab_company_settings');
    if (panel?.classList.contains('active')) {
      delete panel.dataset.companySettingsMounted;
      mount(panel);
    }
  });
  document.addEventListener('DOMContentLoaded', () => setTimeout(updateSidebarVisibility, 50));
})();

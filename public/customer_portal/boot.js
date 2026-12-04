/* customer_portal/boot.js: the portal's loading screen (GP-199).
 *
 * Runs at once, before the deferred scripts, and draws the company's loading screen (logo, name and colour,
 * powered by FirstMate) inside #customerPortalApp. The brand comes from the last visit (localStorage) and then from
 * the portal's small brand read, so it shows long before the whole portal arrives. customer_portal.js replaces the
 * screen when it renders. If nothing has replaced it after a while, the screen says so and offers to try again.
 */
(function(){
  var root = window;
  var cfg = root.__CUSTOMER_PORTAL || {};
  var mount = document.getElementById('customerPortalApp');
  if (!mount) return;
  // Style variants to compare (GP-478): ?v=1..5 layers variants/vN.css and vN.js over the portal. No v, or v=0, is
  // the portal as it is. The page's v is not the ?v= on its asset URLs.
  var variant = (/^[1-5]$/.exec(new URLSearchParams(location.search).get('v') || '') || [''])[0];
  if (variant) {
    var variantBase = new URL('variants/v' + variant, (document.currentScript && document.currentScript.src) || location.href).href;
    var bust = '?t=' + Date.now();
    document.documentElement.setAttribute('data-cp-variant', variant);
    var variantCss = document.createElement('link');
    variantCss.rel = 'stylesheet';
    variantCss.href = variantBase + '.css' + bust;
    document.head.appendChild(variantCss);
    var variantJs = document.createElement('script');
    variantJs.src = variantBase + '.js' + bust;
    document.head.appendChild(variantJs);
  }
  var preview = cfg.preview === true || cfg.preview === 'true';
  var portalId = String(cfg.id || '');
  var cacheKey = 'fm_cp_brand:' + portalId;
  var SLOW_AFTER_MS = Number(cfg.slowAfterMs) || 10000;

  function text(key, fallback){
    var language = root.PlatformLanguage;
    var value = language && typeof language.htmlText === 'function' ? language.htmlText('customer-portal', key, fallback) : null;
    return value == null ? fallback : value;
  }
  function escapeHtml(value){
    return String(value == null ? '' : value).replace(/[&<>"']/g, function(match){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[match];
    });
  }
  function hexColor(value){
    var raw = String(value || '').trim();
    if (raw && raw.charAt(0) !== '#') raw = '#' + raw;
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw.toUpperCase() : '';
  }
  function rgb(hex){
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  }
  function onColor(hex){
    var lum = rgb(hex).map(function(value){
      value /= 255;
      return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2] > 0.40 ? '#111111' : '#ffffff';
  }
  function initials(name){
    var words = String(name || '').trim().split(/\s+/).filter(Boolean);
    return (words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : (words[0] || '').slice(0, 2)).toUpperCase();
  }
  function readCache(){
    try { return JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch (_) { return null; }
  }
  function writeCache(brand){
    try { localStorage.setItem(cacheKey, JSON.stringify(brand)); } catch (_) {}
  }

  var message = preview
    ? text('m_8419af21492ff8', 'Loading the customer portal preview')
    : text('m_d2db73f490f1a9', 'Loading your project portal');
  mount.innerHTML =
    '<section class="cp-boot is-pending" data-cp-boot role="status" aria-live="polite" aria-busy="true">' +
      '<div class="cp-boot-center">' +
        '<div class="cp-boot-mark">' +
          '<span class="cp-boot-logo" data-cp-boot-logo></span>' +
        '</div>' +
        '<h1 class="cp-boot-name" data-cp-boot-name></h1>' +
        '<p class="cp-boot-text" data-cp-boot-text>' + message + '</p>' +
        '<div class="cp-boot-bar" aria-hidden="true"><span></span></div>' +
        '<button type="button" class="cp-boot-retry" data-cp-boot-retry hidden>' + text('m_ef39ad5e614a24', 'Try again') + '</button>' +
      '</div>' +
      '<footer class="cp-boot-powered">' +
        '<img src="../images/logo_square.png" alt="" width="18" height="18">' +
        '<span>' + text('m_2cb43f3b6430c4', 'Powered by FirstMate') + '</span>' +
      '</footer>' +
    '</section>';
  var screen = mount.querySelector('[data-cp-boot]');

  function paint(brand){
    if (!screen.isConnected || !brand) return;
    var colors = brand.colors || {};
    var primary = hexColor(colors.primary) || hexColor(colors.accent);
    if (primary) {
      var style = document.documentElement.style;
      style.setProperty('--cp-primary', primary);
      style.setProperty('--cp-primary-rgb', rgb(primary).join(','));
      style.setProperty('--cp-on-primary', onColor(primary));
    }
    var name = String(brand.name || '').trim();
    screen.querySelector('[data-cp-boot-name]').textContent = name;
    var logoBox = screen.querySelector('[data-cp-boot-logo]');
    var logo = String(brand.logo || '').trim();
    var monogram = function(){
      logoBox.classList.add('is-monogram');
      logoBox.textContent = initials(name);
    };
    logoBox.classList.remove('is-monogram');
    logoBox.textContent = '';
    if (logo) {
      var img = document.createElement('img');
      img.alt = name;
      img.onerror = function(){ img.remove(); monogram(); };
      img.src = logo;
      logoBox.appendChild(img);
    } else if (name) {
      monogram();
    }
    screen.classList.remove('is-pending', 'is-plain');
    screen.classList.add('is-branded');
  }
  function settle(){
    // No brand to show: the FirstMate screen without a company placeholder.
    if (screen.isConnected && screen.classList.contains('is-pending')) {
      screen.classList.remove('is-pending');
      screen.classList.add('is-plain');
    }
  }

  var cached = readCache();
  if (cached) paint(cached);
  if (portalId && typeof fetch === 'function') {
    var base = String((root.__APP && root.__APP.platformApiBase) || '/v1/platform').replace(/\/+$/, '');
    var url = base + '/customer-portals/' + (preview ? 'preview/' : '') + encodeURIComponent(portalId) + '/brand';
    fetch(url, { credentials: preview ? 'include' : 'same-origin', headers: { accept: 'application/json' } })
      .then(function(response){ return response.ok ? response.json() : null; })
      .then(function(body){
        var org = body && body.organization;
        if (!org) return settle();
        var brand = { name: org.name || '', logo: org.logo || '', colors: org.colors || {} };
        writeCache(brand);
        paint(brand);
      })
      .catch(settle);
  } else {
    settle();
  }

  function offerRetry(){
    var retry = screen.querySelector('[data-cp-boot-retry]');
    if (!retry.hidden) return;
    retry.hidden = false;
    retry.addEventListener('click', function(){ location.reload(); });
  }
  var slowTimer = setTimeout(function(){
    if (!screen.isConnected || screen.classList.contains('is-error')) return;
    screen.classList.add('is-slow');
    screen.querySelector('[data-cp-boot-text]').textContent = text('m_336db49ce6e681', 'This is taking longer than usual.');
    offerRetry();
  }, SLOW_AFTER_MS);

  // customer_portal.js shows a failed load here, on the same branded screen: a heading, plain words and Try again.
  root.CustomerPortalBoot = {
    fail: function(title, detail){
      clearTimeout(slowTimer);
      if (!screen.isConnected) mount.appendChild(screen);
      settle();
      screen.classList.remove('is-slow');
      screen.classList.add('is-error');
      screen.setAttribute('aria-busy', 'false');
      screen.setAttribute('role', 'alert');
      var heading = document.createElement('h2');
      heading.className = 'cp-boot-error-title';
      heading.textContent = title;
      var textNode = screen.querySelector('[data-cp-boot-text]');
      var old = screen.querySelector('.cp-boot-error-title');
      if (old) old.remove();
      textNode.before(heading);
      textNode.textContent = detail;
      offerRetry();
      return screen;
    }
  };
})();

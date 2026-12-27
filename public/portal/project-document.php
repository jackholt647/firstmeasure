<?php
// What a project document loads (GP-442, docs/architecture/window-shell.md "What a project document loads").
//
// A project window or docked pane is this same page in a frame (index.php?projectWindow=<token> or ?projectPane=):
// a document that shows one project and never the portal around it. Such a page leaves out the scripts of the
// portal's own apps (boards, Settings, People, Scheduling, studios, the top bar, ...), which a project's tabs and
// trays never use: about a third of the portal's scripts and their CSS. Everything a project tab, tray, tour, setup
// or the navigator uses stays; billing and Settings are the parent portal's (project-request/app.js bridges them).
//
// Each script left out is replaced by `<script>fmProjectDocumentScript(<tag>, <src>)</script>` (the TikTok Pixel
// block too, with no src). The head script below decides: in a frame its parent portal has accepted as a project
// window or pane, the script is only recorded (FirstMateProjectDocument.load() runs one later, e.g. the instant
// report viewer); anywhere else (the URL opened by hand, a stale token) it writes the original tag in place, so the
// page is the whole portal again. The service worker never keeps such a page as the person's shell (sw.js
// RENDER_PARAMS).

/** Script paths (from the site root, as index.php writes them) a project document leaves out. A trailing "/" is a folder. */
const PORTAL_PROJECT_DOCUMENT_SKIPS = [
    // Page analytics: a project window is part of the page the person opened, not a page view of its own. The
    // TikTok Pixel block (tiktok-pixel.php) is left out the same way.
    'https://www.googletagmanager.com/',
    // 3D and imagery for the portal's project board (projects/viewer.js); the report viewer loads its own.
    'https://cdn.jsdelivr.net/npm/geotiff',
    'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',
    'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js',
    // Editors and website tools no project tab opens in its own document. (web-widgets and portal-widgets stay: they
    // register document widget kinds the Docs tab's covers and the document editor draw.)
    'libraries/platform-terminology/editor.js',
    'libraries/websites-api/',
    'libraries/domains-api/',
    'libraries/platform-widgets/forms-widgets.js',
    'libraries/canvassing-api/',
    // The portal's chrome: top bar, its search and tray, the account switcher, sign-up, app download, app catalog setups.
    'portal/scripts/topbar.js',
    'portal/scripts/topbar-artifacts.js',
    'libraries/platform-action-items/todo-tray.js',
    'libraries/account-switcher/',
    'portal/landing/shared/signup-widget.js',
    'libraries/phone-features/app-download.js',
    'libraries/app-setup-workflows/',
    // Portal tabs. A project window's tabs are project apps (project-request, materials, docs, ...), which stay, and
    // so does the contact window (contacts/modal.js): To Do items, flows and apps open contacts from inside a window.
    'libraries/apps/projects/',
    'libraries/apps/proposals/global.js',
    'libraries/apps/contacts/app.js',
    'libraries/apps/scheduling/',
    'libraries/apps/financials/',
    'libraries/apps/invoices/',
    'libraries/apps/stats/',
    'libraries/apps/payroll/core.js',
    'libraries/apps/payroll/app.js',
    'libraries/apps/training/',
    'libraries/apps/equipment/',
    'libraries/apps/documents/studio.js',
    'libraries/apps/documents/template-editor.js',
    'libraries/apps/web-editor/',
    'libraries/apps/chat/',
    'libraries/apps/canvassing/',
    'libraries/apps/billing/',
    'libraries/apps/help/',
    'libraries/apps/people/',
    'libraries/apps/promo-inject/',
    'libraries/apps/referrals/',
    'libraries/apps/onboarding/',
    // Settings pages, except the one a project tab uses (the Texts and Calls setup's SMS registration).
    'libraries/apps/settings/',
];
const PORTAL_PROJECT_DOCUMENT_KEEPS = [
    'libraries/apps/settings/sms-registration.js',
];

/** Whether this request is for a project window or docked pane document. */
function portalProjectDocument(): bool
{
    return isset($_GET['projectWindow']) || isset($_GET['projectPane']);
}

/** The path of a script src as listed in PORTAL_PROJECT_DOCUMENT_SKIPS: no query, no leading "../" or "/". */
function portalProjectDocumentPath(string $src): string
{
    $path = preg_replace('/[?#].*$/', '', html_entity_decode($src, ENT_QUOTES));
    if (preg_match('#^https?://#', $path)) return $path;
    return ltrim(preg_replace('#^(\.\./)+#', '', $path), '/');
}

function portalProjectDocumentSkips(string $src): bool
{
    $path = portalProjectDocumentPath($src);
    if (!preg_match('#^https?://#', $path) && strpos($path, 'libraries/') !== 0 && strpos($path, 'portal/') !== 0) $path = 'portal/' . $path;
    $matches = static function (array $list) use ($path): bool {
        foreach ($list as $entry) {
            if (substr($entry, -1) === '/' ? strpos($path, $entry) === 0 : $path === $entry) return true;
        }
        return false;
    };
    return $matches(PORTAL_PROJECT_DOCUMENT_SKIPS) && !$matches(PORTAL_PROJECT_DOCUMENT_KEEPS);
}

/** The head script that decides, before any other script, whether this document is a project window or pane. */
function portalProjectDocumentHead(): string
{
    return <<<'HTML'
<script id="fm-project-document">
  (function(){
    var name = window.name || '', frame = false, skipped = [];
    try {
      var parent = window.parent;
      if (parent !== window && name.indexOf('fm-project-window:') === 0) frame = !!(parent.FirstMateProjectWindows && parent.FirstMateProjectWindows.accepts(name.slice(18), window));
      else if (parent !== window && name.indexOf('fm-project-pane:') === 0) frame = !!(parent.FirstMateProjectLayout && parent.FirstMateProjectLayout.accepts(name.slice(16), window));
    } catch (_) {}
    var loading = {};
    window.fmProjectDocumentScript = function(tag, src){
      if (!frame) { document.write(tag); return; }
      if (src) skipped.push(new URL(src, document.baseURI).href);
    };
    // A script this document left out, loaded now and once (by path, any ?v=). Resolves when it has run.
    function load(path){
      var href = skipped.filter(function(src){ return src.indexOf(path) !== -1; })[0];
      if (!href) return Promise.resolve(false);
      return loading[href] || (loading[href] = new Promise(function(resolve, reject){
        var script = document.createElement('script');
        script.src = href; script.async = false;
        script.onload = function(){ resolve(true); };
        script.onerror = function(error){ delete loading[href]; script.remove(); reject(error); };
        document.head.appendChild(script);
      }));
    }
    window.FirstMateProjectDocument = { frame: frame, skipped: skipped, load: function(paths){ return Promise.all([].concat(paths).map(load)); } };
  })();
</script>
HTML;
}

/** index.php's output for a project document: the head script first, each left-out script tag replaced. */
function portalProjectDocumentFilter(string $html): string
{
    $flags = JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT;
    $html = preg_replace('/<head>/', "<head>\n" . portalProjectDocumentHead(), $html, 1);
    $html = preg_replace_callback('#<!-- TikTok Pixel Code Start -->.*?<!-- TikTok Pixel Code End -->#s', static function (array $match) use ($flags): string {
        return '<script>fmProjectDocumentScript(' . json_encode($match[0], $flags) . ',null)</script>';
    }, $html, 1);
    return preg_replace_callback('#<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*</script>#', static function (array $match) use ($flags): string {
        if (!portalProjectDocumentSkips($match[1])) return $match[0];
        return '<script>fmProjectDocumentScript(' . json_encode($match[0], $flags) . ',' . json_encode(html_entity_decode($match[1], ENT_QUOTES), $flags) . ')</script>';
    }, $html);
}

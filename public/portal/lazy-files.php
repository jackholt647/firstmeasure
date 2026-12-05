<?php
// Files the portal page does not load at start (docs/architecture/lazy-apps.md).
//
// index.php keeps one script tag per browser file, in the order the files run. The files listed under "lazy" in
// libraries/app-runtime/lazy-files.json are not needed until an app that uses them is opened, so their tags are
// taken out of the page that is sent. What was taken out is handed to the apps runtime
// (libraries/app-runtime/firstmate-embeddable-apps.js) as window.__FM_APP_FILES: each waiting file with the exact
// address its tag had, which waiting files a file needs, and the content version of every other file an app
// declares. The runtime loads them, in the page's order, when an app is opened.
//
// Nothing here decides what may wait: that is the JSON file, checked by tools/lazy-apps/report.mjs and
// tests/lazy-apps.test.mjs.

require_once __DIR__ . '/asset-version.php';

/** lazy-files.json, or null when it cannot be read (the page then loads everything, as it always did). */
function portalLazyFiles(): ?array
{
    static $data = false;
    if ($data !== false) return $data;
    // FIRSTMATE_LAZY_APPS=0 sends the page as it was: every file at start.
    if (getenv('FIRSTMATE_LAZY_APPS') === '0') return $data = null;
    $raw = @file_get_contents(__DIR__ . '/../libraries/app-runtime/lazy-files.json');
    $parsed = is_string($raw) ? json_decode($raw, true) : null;
    return $data = (is_array($parsed) && is_array($parsed['lazy'] ?? null)) ? $parsed : null;
}

/** A script src as index.php writes it ("../libraries/x.js?v=1", "scripts/core.js", "/libraries/x.js") as a path under public/. */
function portalLazyFilePath(string $src): string
{
    $path = preg_replace('/[?#].*$/', '', html_entity_decode($src, ENT_QUOTES));
    if (preg_match('#^(https?:)?//#', $path)) return '';
    if (strpos($path, '/') === 0) return ltrim($path, '/');
    if (strpos($path, '../') === 0) return preg_replace('#^(\.\./)+#', '', $path);
    return 'portal/' . $path;
}

/** The content version of a file given as a path under public/, or '' when there is no such file. */
function portalLazyFileVersion(string $file): string
{
    $version = portalAssetVersion(strpos($file, 'portal/') === 0 ? substr($file, 7) : '../' . $file);
    return $version === 'missing' ? '' : $version;
}

/** index.php's output without the tags of waiting files, and with what the runtime needs to load them later. */
function portalLazyFilesFilter(string $html): string
{
    $data = portalLazyFiles();
    if (!$data) return $html;
    $lazy = array_flip($data['lazy']);
    $waiting = [];
    $filtered = preg_replace_callback('#[ \t]*<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*</script>[ \t]*\r?\n?#', static function (array $match) use ($lazy, &$waiting): string {
        $file = portalLazyFilePath($match[1]);
        if ($file === '' || !isset($lazy[$file]) || isset($waiting[$file])) return $match[0];
        // A tag with an attribute besides src (defer, a data- mark) is not one this can load the same way later.
        if (!preg_match('#^\s*<script src="[^"]+">\s*</script>\s*$#', $match[0])) return $match[0];
        $waiting[$file] = html_entity_decode($match[1], ENT_QUOTES);
        return '';
    }, $html);
    if (!is_string($filtered)) return $html;
    $versions = [];
    foreach (($data['files'] ?? []) as $file) {
        if (isset($waiting[$file])) continue;
        $version = portalLazyFileVersion($file);
        if ($version !== '') $versions[$file] = $version;
    }
    // This runs while the output is flushed, after the shutdown function that saves the version cache.
    portalAssetVersionCacheSave();
    $payload = [
        'lazy' => (object) $waiting,
        'needs' => (object) ($data['needs'] ?? []),
        'provides' => (object) ($data['provides'] ?? []),
        'versions' => (object) $versions,
    ];
    $script = '<script id="fm-app-files">window.__FM_APP_FILES=' . json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) . ';</script>';
    $with = preg_replace('/<head>/', "<head>\n" . $script, $filtered, 1, $count);
    // Without a place to say what was taken out, nothing is taken out.
    return (is_string($with) && $count === 1) ? $with : $html;
}

/** What index.php sends: waiting files taken out, then (in a project window or pane) the portal's own apps. */
function portalDocumentFilter(string $html): string
{
    $html = portalLazyFilesFilter($html);
    return (function_exists('portalProjectDocument') && portalProjectDocument()) ? portalProjectDocumentFilter($html) : $html;
}

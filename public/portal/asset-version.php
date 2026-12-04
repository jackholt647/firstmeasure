<?php
// Content versions are shared by the portal and its isolated project windows.
// A timestamp per request forces every window to download the entire shell again.
//
// The version is the first 16 hex digits of the file's sha256. Hashing every file on every page render read
// about 24 MB per request (scaling audit 2026-12-04, browser finding 10). The hashes are now computed once per
// release: they are kept in a small JSON file in the temporary directory, named after this directory (each
// release has its own), and an entry is reused while the file's size and modification time are unchanged. A
// render then costs one stat per file. The versions themselves are exactly what they were.

function portalAssetVersionCacheFile(): string {
    return rtrim(sys_get_temp_dir(), "/\\") . DIRECTORY_SEPARATOR . 'firstmate-asset-versions-' . substr(sha1(__DIR__), 0, 16) . '.json';
}

/** The stored versions, read once per request: relative path => [mtime, size, version]. */
function &portalAssetVersionCache(): array {
    static $cache = null;
    if ($cache === null) {
        $cache = ['files' => [], 'dirty' => false];
        $raw = @file_get_contents(portalAssetVersionCacheFile());
        $stored = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
        if (is_array($stored) && ($stored['dir'] ?? null) === __DIR__ && is_array($stored['files'] ?? null)) {
            $cache['files'] = $stored['files'];
        }
        register_shutdown_function('portalAssetVersionCacheSave');
    }
    return $cache;
}

function portalAssetVersionCacheSave(): void {
    $cache = &portalAssetVersionCache();
    if (!$cache['dirty']) return;
    $cache['dirty'] = false;
    $file = portalAssetVersionCacheFile();
    $temporary = $file . '.' . getmypid() . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $json = json_encode(['dir' => __DIR__, 'files' => $cache['files']]);
    // Written beside the target and renamed, so another request never reads half a file.
    if ($json === false || @file_put_contents($temporary, $json) === false) return;
    if (!@rename($temporary, $file)) @unlink($temporary);
}

function portalAssetVersion(string $relativePath): string {
    static $versions = [];
    if (isset($versions[$relativePath])) return $versions[$relativePath];
    $path = __DIR__ . '/' . $relativePath;
    $stat = is_file($path) ? @stat($path) : false;
    if (!$stat) return $versions[$relativePath] = 'missing';
    $mtime = (int) $stat['mtime'];
    $size = (int) $stat['size'];
    $cache = &portalAssetVersionCache();
    $entry = $cache['files'][$relativePath] ?? null;
    // A file changed within the last few seconds could change again without its time or size moving: hash it.
    $settled = $mtime < time() - 3;
    if ($settled && is_array($entry) && count($entry) === 3 && $entry[0] === $mtime && $entry[1] === $size
        && is_string($entry[2]) && preg_match('/^[0-9a-f]{16}$/', $entry[2])) {
        return $versions[$relativePath] = $entry[2];
    }
    $hash = hash_file('sha256', $path);
    if (!$hash) return $versions[$relativePath] = 'missing';
    $version = substr($hash, 0, 16);
    if ($settled) {
        $cache['files'][$relativePath] = [$mtime, $size, $version];
        $cache['dirty'] = true;
    }
    return $versions[$relativePath] = $version;
}

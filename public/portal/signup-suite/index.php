<?php
// The Signup Suite (docs/architecture/signup-journey.md): a development tool forked from the signup sandbox. It
// launches pre-authenticated test organizations, so like the sandbox it exists only on local and development hosts;
// /v1/signup-suite already answers 404 in production.
require_once __DIR__ . '/../signup-sandbox/available.php';
if (!fm_signup_sandbox_available()) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Not found.';
    exit;
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="theme-color" content="#d93025">
    <title>Signup Suite</title>
    <link rel="icon" type="image/png" href="/images/icon.png">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css">
    <link rel="stylesheet" href="/fonts.css">
    <link rel="stylesheet" href="../signup-sandbox/sandbox.css?v=6">
    <link rel="stylesheet" href="suite.css?v=10">
</head>
<body class="ss-body">
    <header class="sbx-topbar">
        <div class="sbx-topbar-title">
            <i class="fa-solid fa-rocket"></i>
            <span>Signup Suite</span>
            <span class="sbx-dev-badge">DEV</span>
        </div>
        <div class="sbx-topbar-actions ss-topbar-actions">
            <a class="sbx-btn ss-topbar-link" href="/portal/signup-sandbox/"><i class="fa-solid fa-diagram-project"></i><span>Signup Workflows</span></a>
            <button class="sbx-icon-btn ss-help-btn" id="ss-help-btn" title="Help" aria-label="Help"><i class="fa-solid fa-circle-question"></i></button>
        </div>
    </header>
    <main class="ss-layout" id="ss-layout">
        <aside class="ss-side">
            <nav class="ss-tabs" id="ss-tabs" role="tablist">
                <button class="ss-tab" data-tab="launch" role="tab"><i class="fa-solid fa-rocket"></i> Launch</button>
                <button class="ss-tab" data-tab="instances" role="tab"><i class="fa-solid fa-building"></i> Instances</button>
                <button class="ss-tab" data-tab="presets" role="tab"><i class="fa-solid fa-bookmark"></i> Presets</button>
            </nav>
            <div class="ss-side-body" id="ss-side-body"></div>
        </aside>
        <section class="ss-main" id="ss-main"></section>
    </main>
    <div class="sbx-modal-backdrop" id="sbx-modal-backdrop" hidden>
        <div class="sbx-modal" id="sbx-modal" role="dialog" aria-modal="true"></div>
    </div>
    <div class="sbx-toast" id="sbx-toast" hidden></div>
    <script src="suite.js?v=16"></script>
</body>
</html>

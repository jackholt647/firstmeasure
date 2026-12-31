<?php

// A link somebody was sent (`/l/<token>`) is opened by Node, which this web server only reaches under /v1.
if (preg_match('~^/l/([A-Za-z0-9._%\~-]{8,600})/?(?:\?|$)~', (string) ($_SERVER['REQUEST_URI'] ?? ''), $link)) {
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer');
    header('Location: /v1/l/' . $link[1], true, 302);
    exit;
}

// Keep the application entry point independent of proxy scheme detection. A
// relative redirect preserves HTTPS when TLS terminates at the load balancer.
header('Location: /portal/', true, 302);
exit;

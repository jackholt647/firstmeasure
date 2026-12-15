<?php
// The standalone canvassing page is retired (GP-640, GP-642): Canvassing is the portal's Canvassing app.
// Old links and saved home-screen icons land there; the portal signs the person in first when needed.
header('Cache-Control: no-store');
header('Location: /portal/?tab=canvassing', true, 302);
exit;

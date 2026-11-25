# Development: App Studio content host (2026-11-24)

`1m8usercontent.com` serves the document a custom app's frame runs in, and nothing else. Design:
[App Studio, "The content host"](../../docs/architecture/app-studio.md#the-content-host). Development only;
production is unchanged and nothing points at it.

This is host configuration, not a release record (the dev push router keeps those). Times below are UTC (2026-11-25).

## Where it stands

| | |
|---|---|
| Dev web node answers the content host | Yes: `/frame/v<N>/shell.html` with the frame's policy as headers, everything else 404 |
| Certificate for `1m8usercontent.com` | **No.** Needs Jack (below). Until then a browser refuses `https://1m8usercontent.com` |
| `APP_STUDIO_CONTENT_ORIGIN` on dev | **Not set.** Frames on dev run from `srcdoc`, as before |
| Code | Release `platform-20261125040323-7b3483b5` (canonical `7b3483b5`): the setting, the `src` path and the fallback |

## How TLS ends on dev

`dev.1m8.ai` and `1m8usercontent.com` (apex and `*`, Cloudflare DNS-only records) both resolve to the development
load balancer, 209.38.173.3. The load balancer ends TLS with a DigitalOcean-managed Let's Encrypt certificate whose
only name is `dev.1m8.ai` (checked with `openssl s_client`: `CN=dev.1m8.ai`, one SAN, expires 2027-01-24), redirects
http to https itself, and passes requests to the web node on port 80 with the original `Host`. The node holds no
certificate and listens on 80 only. So the content host needs nothing on the node for TLS, and cannot get a
certificate from the node: the name has to be on a certificate the load balancer presents.

## Host changes (outside releases)

Dev web primary (`147.182.236.135`, `do-623093448`), as root, with
[`install-development-usercontent.sh`](install-development-usercontent.sh):

- `/etc/nginx/sites-available/firstmeasure-development-usercontent`, a copy of
  [`nginx-development-usercontent.conf`](nginx-development-usercontent.conf), linked from `sites-enabled`. One
  server for `1m8usercontent.com` and `*.1m8usercontent.com`: `/frame/v<N>/shell.html` (GET and HEAD only, the
  query string dropped) goes to Node's `/v1/app-studio/frame/v<N>/shell.html` with no cookie, no `Authorization`
  and no body; `Set-Cookie` is dropped from the answer; every other path is 404 with `no-store`. Its own access
  log, `/var/log/nginx/usercontent.access.log`.
- Nothing else was changed: not the main site file, not `/etc/firstmeasure`, not systemd.

Remove it with `install-development-usercontent.sh --remove` (unlinks, reloads, checks health).

Before this, the main dev site was the only server on port 80 and so answered every name: the whole dev application
was reachable as `https://1m8usercontent.com/` (behind a certificate warning). It no longer is.

## What went wrong: dev answered 503 for about 90 seconds

The first install named the file `firstmate-usercontent-development`. `sites-enabled/*` is read in name order and
nginx makes the first server of a port its default; that name sorts before `firstmeasure-development`, so the content
host became the default server. The load balancer's health check asks for `/v1/health/ready` by address, which
matches no server name and goes to the default: it got 404, and the load balancer took the only web node out.
dev.1m8.ai answered 503 from about 03:54:50 to 03:56:20. The link was removed at 03:55:30 and the load balancer put
the node back after its next healthy checks.

What prevents it now: the file is named to sort after the main site, and the installer asks for the health check by
address five times after every reload and puts everything back if any answer is not 200. Anyone adding a site file
to a web node should do the same; the main site has no `default_server` of its own to protect it.

## Certificate: needs Jack

The load balancer, DNS and DigitalOcean are not an agent's to change. The ways to get one:

1. **As dev.1m8.ai has one (DigitalOcean-managed).** DigitalOcean only issues and renews Let's Encrypt
   certificates for names whose DNS it hosts, and this zone is at Cloudflare. So: move the zone's nameservers to
   DigitalOcean (a change at the registrar, OpenSRS), recreate the two A records there, create a certificate that
   names `dev.1m8.ai`, `1m8usercontent.com` and `*.1m8usercontent.com`, and select it on the load balancer's HTTPS
   rule. Renews itself; nothing sits between the browser and our load balancer. Not checked: that one managed
   certificate may mix names from two zones (DigitalOcean's documents allow a list of names and require each to
   be on its DNS, and a load balancer rule takes one certificate).
2. **Cloudflare in front.** Turn the proxy on for the two A records and set the zone's SSL mode to Full.
   Cloudflare then presents its own certificate (apex and `*`), renews it, and caches the document. No
   DigitalOcean change. The leg from Cloudflare to the load balancer is encrypted but not authenticated, because
   the load balancer still shows `dev.1m8.ai`'s certificate (Full does not check it; Full (strict) would refuse
   it). It can be made strict later with a Cloudflare origin certificate uploaded to the load balancer.
3. **A certificate uploaded to the load balancer by hand.** Works with DNS where it is, but nothing renews it:
   every 90 days someone uploads a new one, or an API token does. Not recommended.

## Turning the setting on (after the certificate; not run)

`curl -sI https://1m8usercontent.com/frame/v1/shell.html` must answer 200 with `content-security-policy` and
**without** `-k` first. Then on every dev web node, as root:

```sh
printf 'APP_STUDIO_CONTENT_ORIGIN=https://1m8usercontent.com\n' > /etc/firstmeasure/development-app-studio.env
for s in firstmeasure-development-web firstmeasure-development-web-standby; do
  mkdir -p /etc/systemd/system/$s.service.d
  printf '[Service]\nEnvironmentFile=/etc/firstmeasure/development-app-studio.env\n' > /etc/systemd/system/$s.service.d/zz-app-studio-content.conf
done
systemctl daemon-reload
systemctl restart firstmeasure-development-web-standby   # wait until 127.0.0.1:3202/v1/health/ready is 200
systemctl restart firstmeasure-development-web           # the standby answers meanwhile
```

A release does not pick this up by itself: its rolling replace keeps the environment the service started with, so
the restart is needed once. Then an open custom app's frame has `data-fm-frame="host"` and a `src` on the content
host. To turn it off, empty the file and restart the same way; pages fall back to `srcdoc` on their own.

## New web nodes

The site file and (later) the environment file live on the node, so a pool member built from the current image has
neither: the content host's names reach its main site instead (the whole dev application, as before today), and
its sessions name no content host. Pages cope (the shell does not answer there, so they fall back to `srcdoc` after
a short wait), and `fleet.configs` in the router's status shows the nodes disagreeing once the setting is on. The
fix is a pool image taken after these changes (Jack's), or running the installer on the new node.

## Verified

Through the load balancer, with `-k` because of the certificate:

- `GET` and `HEAD /frame/v1/shell.html`: 200, `content-security-policy: sandbox allow-scripts; default-src 'none';
  ...`, `nosniff`, `no-referrer`, `cache-control: public, max-age=300` (kit 1 is a draft), no `Set-Cookie` with or
  without a cookie sent; the body is byte for byte `https://dev.1m8.ai/app-kit/v1/shell.html`. The same on
  `app1.1m8usercontent.com`.
- 404: `/`, `/portal/`, `/login.php`, `/v1/health/ready`, `/v1/app-studio/frame/v1/shell.html`, `/app-kit/v1/shell.html`,
  `/frame/v1/kit.js`, `/frame/v1/shell.html/`, `/frame/v0/…`, `/frame/v1000/…`, `/frame/v99/…` (no such kit),
  `/__dev-push/status.json`. `POST` to the shell: 405.
- Without `-k`: curl refuses the certificate (exit 60), as a browser does.

In real Chromium on dev.1m8.ai, signed in as the sandbox test organization's test user (`org_9f0456a8abf59b72`),
opening its published app "Contact notes" (`capp_0d222529c1b6`), at 1440x900 and 390x844:

- As dev is now (setting off): the server's session says `frame_origin: ""`; the frame is `srcdoc`; no request
  reaches the content host; the app starts.
- With the session naming the content host and the browser told to accept the certificate (standing in for the one
  that is missing; the session answer was changed in the browser, since the server's setting is off): the frame's
  `src` is `https://1m8usercontent.com/frame/v1/shell.html`, `sandbox="allow-scripts"`, the document inside reports
  origin `null`, cookies and storage are refused, the app shows the test contact, and the content host received
  one request with no cookie and no referrer.
- The same, with the certificate refused as it is today: one failed request, then the app starts from `srcdoc`
  about 2.3 seconds later.

Tests: `tests/app-host-browser.test.ts` (8 pass: the isolation test for both sources, the fallback),
`tests/app-studio.test.ts` (5 pass), `tests/app-kit.test.mjs` (4 pass).

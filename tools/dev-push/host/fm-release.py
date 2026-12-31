#!/usr/bin/env python3
"""Dev host release helper for the dev push router (docs/architecture/dev-lanes.md).

Installed as /usr/local/sbin/fm-release on every dev role by tools/dev-push/host/install.sh. The router's key may run
only this (forced command `fm-release ssh`), so a dev host activates nothing but a release the router staged here.

  rsync --server ... <releases root>/<sha>.staging/     receive a release tree (validated, then run as rsync)
  fm-release finish <lane> <sha>      < manifest.json   check the staged tree is exactly the manifest, make it a release
  fm-release activate <lane> <sha> [--expect <sha>|-]   switch `current`, hand Node over (rolling replace, standby handover or restart), wait for readiness, roll back on failure
  fm-release rollback <lane> <sha>                      switch back to an existing release
  fm-release status [<lane>]                            JSON: current release, receipts, free space
  fm-release tree <lane>                                JSON: every file of the current release with its sha256
  fm-release prune <lane> [--keep N] [--days D]         delete old release directories (never current or previous)
  fm-release seal on|off                                make /opt/firstmeasure immutable (only this helper switches `current`)
  fm-release guard on|off                               seal + an SSH banner naming submit.mjs (root only; at cutover)
  fm-release check <lane> <name>      < paths.json      php -l / node --check of files in a release
  fm-release publish                  < status.json     web only: the router status document, served at /__dev-push/status.json

Lanes: `platform` switches /opt/firstmeasure/current (the role's releases root holds the releases); any other lane
switches /opt/firstmeasure/lanes/<lane>/current with releases in /opt/firstmeasure/lanes/<lane>/releases.
Role settings: /etc/firstmeasure/dev-push-role.json.
"""
import fcntl
import hashlib
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import sys
import time
import urllib.request

ROOT = pathlib.Path(os.environ.get("FM_RELEASE_ROOT", "/opt/firstmeasure"))
CONFIG = pathlib.Path(os.environ.get("FM_RELEASE_CONFIG", "/etc/firstmeasure/dev-push-role.json"))
PROC = pathlib.Path(os.environ.get("FM_RELEASE_PROC", "/proc"))
LOCK = pathlib.Path(os.environ.get("FM_RELEASE_LOCK", "/run/lock/fm-release.lock"))
SHA = re.compile(r"^[0-9a-f]{40}(-dp)?$")  # release name: the commit, or <commit>-dp beside an old-tool directory
LANE = re.compile(r"^[a-z][a-z0-9-]{1,31}$")
RECEIPT = "dev-push-release.json"
AWAITING = pathlib.Path(os.environ.get("FM_RELEASE_AWAITING", "/var/lib/dev-push/awaiting-release"))  # units a new pool node keeps stopped until its first release
# Never part of a release tree: runtime data carried from the running release, and the router's receipt.
HOST_PATHS = ("public/storage", "public/v1/storage", "public/v1/output")
SKIP_IN_TREE = set(HOST_PATHS) | {RECEIPT, "channels-release.json"}
ROLLING_MARK = "v1-rolling-replace"  # dist/src/server.js of a Node cluster primary that hands over on SIGHUP (FM-389)
ROLLING_TIMEOUT = int(os.environ.get("FM_RELEASE_ROLLING_TIMEOUT", "300"))
STANDBY_TIMEOUT = int(os.environ.get("FM_RELEASE_STANDBY_TIMEOUT", "90"))
READY_TIMEOUT = int(os.environ.get("FM_RELEASE_READY_TIMEOUT", "120"))
HANDED = []  # services moved by a standby handover in this run (reported by activate)


class StandbyNotReady(RuntimeError):
    """The standby did not come up on the release; the main service was never touched."""


def out(value, code=0):
    sys.stdout.write(json.dumps(value) + "\n")
    sys.stdout.flush()
    sys.exit(code)


def fail(message, **extra):
    out({"ok": False, "error": message, **extra}, 1)


def config():
    return json.loads(CONFIG.read_text())


def lane_dirs(lane):
    if not LANE.match(lane):
        fail(f"bad lane {lane!r}")
    if lane == "platform":
        return pathlib.Path(config()["releases_root"]), ROOT / "current"
    base = ROOT / "lanes" / lane
    return base / "releases", base / "current"


def current_release(link):
    return link.resolve() if link.is_symlink() or link.exists() else None


def file_sha(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def walk(tree, trust=None):
    """{rel: [sha256, size, mode]} for files and {rel: target} for symlinks, excluding host paths. A file that is still
    the same inode as in `trust` (the verified release it was hard-linked from) is not read again: its sha256 is None."""
    files, links = {}, {}
    tree = str(tree)
    trust = str(trust) if trust else None
    for dirpath, dirnames, filenames in os.walk(tree):
        rel_dir = os.path.relpath(dirpath, tree).replace(os.sep, "/")
        rel_dir = "" if rel_dir == "." else rel_dir + "/"
        keep = []
        for name in dirnames:
            rel = rel_dir + name
            full = os.path.join(dirpath, name)
            if rel in SKIP_IN_TREE:
                continue
            if os.path.islink(full):
                links[rel] = os.readlink(full)
            else:
                keep.append(name)
        dirnames[:] = keep
        for name in filenames:
            rel = rel_dir + name
            if rel in SKIP_IN_TREE:
                continue
            full = os.path.join(dirpath, name)
            if os.path.islink(full):
                links[rel] = os.readlink(full)
                continue
            st = os.stat(full)
            same = False
            if trust:
                try:
                    old = os.stat(os.path.join(trust, rel))
                    same = (old.st_dev, old.st_ino) == (st.st_dev, st.st_ino)
                except OSError:
                    pass
            files[rel] = [None if same else file_sha(full), st.st_size, st.st_mode & 0o777]
    return files, links


def release_id_of(release):
    """RELEASE_ID from a release's release.env (what its server reports); the directory name otherwise."""
    try:
        for line in (pathlib.Path(release) / "release.env").read_text().splitlines():
            if line.startswith("RELEASE_ID="):
                return line.split("=", 1)[1].strip()
    except OSError:
        pass
    return pathlib.Path(release).name


def tree_digest(files, links):
    digest = hashlib.sha256()
    for rel in sorted(files):
        digest.update(f"f {rel} {files[rel][0]}\n".encode())
    for rel in sorted(links):
        digest.update(f"l {rel} {links[rel]}\n".encode())
    return digest.hexdigest()


def main_pid(service):
    return subprocess.run(["systemctl", "show", service, "-p", "MainPID", "--value"], capture_output=True, text=True).stdout.strip()


def environment(service):
    pid = main_pid(service)
    if pid in ("", "0"):
        raise RuntimeError(f"{service} is not running")
    env = dict(item.split("=", 1) for item in (PROC / pid / "environ").read_text().split("\0") if "=" in item)
    if env.get("FIRSTMEASURE_DATA_ENVIRONMENT") != "development":
        raise RuntimeError(f"{service} is not a development process")
    return env


def ready(expected):
    """Readiness of the role's main service on the expected release (as the old deploy.py safety check)."""
    settings = config()
    service = settings["services"][0]
    env = environment(service)
    if settings.get("readiness") == "worker":
        if env.get("RELEASE_ID") != expected:
            raise RuntimeError(f"{service} runs RELEASE_ID {env.get('RELEASE_ID')}, not {expected}")
        code = ("const {inspectRuntimeReadiness}=await import('./dist/src/runtime_health.js');"
                "const r=await inspectRuntimeReadiness({fresh:true});"
                "console.log(JSON.stringify({ok:r.ok,env:r.data_environment,safe:r.outbound_safety?.ok,enforced:r.outbound_safety?.enforced}));process.exit(r.ok?0:1);")
        result = subprocess.run(["node", "--experimental-sqlite", "--input-type=module", "-e", code], cwd=ROOT / "current/public/v1", env=env, capture_output=True, text=True, timeout=45)
        data = json.loads((result.stdout.strip().splitlines() or ["{}"])[-1])
        if result.returncode != 0 or data != {"ok": True, "env": "development", "safe": True, "enforced": True}:
            raise RuntimeError(f"worker readiness: {result.stdout.strip()[-300:]} {result.stderr.strip()[-300:]}")
    else:
        request = urllib.request.Request(f"http://127.0.0.1:{env.get('V1_PORT', '3201')}/v1/health/ready")
        if env.get("LEGACY_PROXY_SECRET"):
            request.add_header("x-firstmeasure-legacy-proxy", env["LEGACY_PROXY_SECRET"])
        # The release a server answers for, not its primary's environment: after a rolling replace the primary still
        # has the environment it started with, and its workers run the new release.
        with urllib.request.urlopen(request, timeout=8) as response:
            data = json.load(response)
        if not (data.get("ok") and data.get("release_id") == expected and data.get("data_environment") == "development"
                and data.get("outbound_safety", {}).get("ok") and data.get("outbound_safety", {}).get("enforced")):
            raise RuntimeError(f"not ready: {json.dumps(data)[:300]}")
    for other in settings["services"][1:]:
        state = subprocess.run(["systemctl", "is-active", other], capture_output=True, text=True).stdout.strip()
        if state != "active":
            raise RuntimeError(f"{other} is {state}")


def wait_ready(expected, seconds):
    error = None
    for _ in range(seconds):
        try:
            ready(expected)
            return None
        except Exception as exc:  # noqa: BLE001
            error = str(exc)
            time.sleep(1)
    return error


def running_jobs():
    settings = config()
    if settings.get("readiness") != "worker":
        return 0
    env = environment(settings["services"][0])
    code = ("const {queryPostgres}=await import('./dist/src/database/postgres.js');"
            "const r=await queryPostgres(\"SELECT COUNT(*)::int AS running FROM firstmeasure_jobs WHERE status='running'\");"
            "console.log(JSON.stringify(r.rows[0]));process.exit(0);")
    result = subprocess.run(["node", "--input-type=module", "-e", code], cwd=ROOT / "current/public/v1", env=env, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        return 0  # the check is advisory; a broken query must not block every release
    return json.loads(result.stdout.strip().splitlines()[-1]).get("running", 0)


def sealed():
    flags = subprocess.run(["lsattr", "-d", str(ROOT)], capture_output=True, text=True).stdout.split()
    return bool(flags) and "i" in flags[0].replace("I", "")


def seal(on):
    if sealed() != on:  # chattr refuses to set +i on a folder that already has it
        subprocess.run(["chattr", "+i" if on else "-i", str(ROOT)], check=True)


def swap(link, target):
    """Atomically point `link` at `target` (the lane's current symlink)."""
    was_sealed = link.parent == ROOT and sealed()
    if was_sealed:
        seal(False)
    try:
        temp = link.with_name(link.name + ".fm-release-next")
        if temp.is_symlink() or temp.exists():
            temp.unlink()
        temp.symlink_to(target)
        os.replace(temp, link)
    finally:
        if was_sealed:
            seal(True)


def rolling_possible(service, target):
    """Whether `service` can move onto `target` without a gap (FM-500). A Node cluster primary (dist/src/server.js)
    replaces its workers one at a time on SIGHUP from the release `current` names, starting each new worker before
    retiring an old one (FM-389), while a restart stops every worker and leaves nginx and the load balancer with
    nothing for the seconds a cold start takes. The primary keeps running the code it started with, so this is only
    for a running primary that has the rolling replace and whose server.js is the target's; otherwise it restarts."""
    if target is None or AWAITING.is_file():
        return False
    if subprocess.run(["systemctl", "is-active", "--quiet", service]).returncode != 0:
        return False
    pid = main_pid(service)
    if pid in ("", "0"):
        return False
    try:
        # The worker (firstmeasure_worker.js) has children too, and SIGHUP stops it: only a server.js primary hands over.
        command = (PROC / pid / "cmdline").read_bytes().split(b"\0")
        if not any(part.endswith(b"dist/src/server.js") for part in command):
            return False
        children = (PROC / pid / "task" / pid / "children").read_text().split()
        started = pathlib.Path(os.readlink(PROC / pid / "cwd"))
        running = (started / "dist/src/server.js").read_bytes()
        wanted = (pathlib.Path(target) / "public/v1/dist/src/server.js").read_bytes()
    except OSError:
        return False
    return bool(children) and ROLLING_MARK.encode() in running and running == wanted


def readable_journal(service):
    """A node made from the pool image gets its own machine id after journald has started, so journald keeps writing under
    the image's id and `journalctl` finds nothing: the rolling replace would wait for a line nobody can read, time out and
    roll back every release (GP-801). Restarting journald moves it to the node's own id; services keep their output."""
    seen = subprocess.run(["journalctl", "-u", service, "-n", "1", "--no-pager", "-o", "cat"], capture_output=True, text=True)
    if "No journal files were found" in seen.stdout + seen.stderr:
        subprocess.run(["systemctl", "restart", "systemd-journald"], capture_output=True)


def rolling_replace(service, target):
    """SIGHUP to the primary, then wait for its log to say the replace onto `target` finished (or failed)."""
    expected = release_id_of(target)
    pid = main_pid(service)
    readable_journal(service)
    time.sleep(1)  # journalctl --since has whole seconds: leave the second of an earlier replace's last line
    since = time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime())
    subprocess.run(["systemctl", "kill", "--kill-whom=main", "--signal=SIGHUP", service], check=True)
    deadline = time.time() + ROLLING_TIMEOUT
    while time.time() < deadline:
        time.sleep(2)
        if main_pid(service) != pid:
            raise RuntimeError(f"{service} restarted during its rolling replace")
        journal = subprocess.run(["journalctl", "-u", service, "--since", since, "--no-pager", "-o", "cat"], capture_output=True, text=True).stdout
        lines = [line for line in journal.splitlines() if "v1 HTTP cluster rolling replace" in line]
        if any(f"rolling replace complete: release={expected} " in line for line in lines):
            return
        failed = [line for line in lines if "rolling replace failed" in line]
        if failed:
            raise RuntimeError(f"{service}: {failed[-1].strip()[-300:]}")
    raise RuntimeError(f"{service}: the rolling replace onto {expected} did not finish within {ROLLING_TIMEOUT} s")


def answers(service):
    """The release id `service` answers ready for on its own port, or None while it does not."""
    try:
        env = environment(service)
        request = urllib.request.Request(f"http://127.0.0.1:{env.get('V1_PORT', '3201')}/v1/health/ready")
        if env.get("LEGACY_PROXY_SECRET"):
            request.add_header("x-firstmeasure-legacy-proxy", env["LEGACY_PROXY_SECRET"])
        with urllib.request.urlopen(request, timeout=8) as response:
            data = json.load(response)
        return data.get("release_id") if data.get("ok") and data.get("data_environment") == "development" else None
    except Exception:  # noqa: BLE001  stopped, starting, refusing or not ready are all "not serving"
        return None


def wait_answers(service, expected, seconds):
    got = None
    for _ in range(seconds):
        got = answers(service)
        if got == expected:
            return None
        time.sleep(1)
    return f"{service} answers for {got}, not {expected}" if got else f"{service} does not answer ready"


def standby_of(settings):
    """The role's standby service: a second copy of the main service on its own port, which nginx uses (`backup`)
    while the main port refuses. Role setting `standby: {"service": "<unit>"}`; none on most roles."""
    name = (settings.get("standby") or {}).get("service")
    return name if name and not AWAITING.is_file() else None


def handover(main, standby, expected):
    """Restart `main` onto the release `current` names without ever leaving both ports down (scaling audit
    2026-12-04, infrastructure finding 6). A restart of the main service is a gap of its stop plus a cold start; the
    standby covered it on the OLD release with one worker, and when it stumbled nginx had nothing (`no live
    upstreams`). Here whichever of the two is serving stays up until the other answers ready on the release:

      main serving      restart the standby onto the release, wait until it answers ready for it (if it never does,
                        stop: the main service was not touched and still serves the release it had), then restart the
                        main service. The standby, already on the release, takes requests while the main one drains
                        and starts. The caller waits for the main service's readiness.
      main not serving  (a rollback after the main service failed to start) the standby is what serves: restart the
                        main service first, wait for it, then bring the standby along."""
    if answers(main) is not None:
        subprocess.run(["systemctl", "restart", standby], capture_output=True)
        error = wait_answers(standby, expected, STANDBY_TIMEOUT)
        if error:
            raise StandbyNotReady(f"standby not ready on {expected}: {error}; {main} was not restarted")
        subprocess.run(["systemctl", "restart", main], capture_output=True)
    else:
        subprocess.run(["systemctl", "restart", main], capture_output=True)
        error = wait_answers(main, expected, READY_TIMEOUT)
        if error:
            raise RuntimeError(f"{error}; {standby} was not restarted")
        subprocess.run(["systemctl", "restart", standby], capture_output=True)
        wait_answers(standby, expected, STANDBY_TIMEOUT)  # the main service serves; a slow standby is not a failure
    HANDED.append(main)


def restart(lane, settings, target=None):
    """Put the role's services on `target` (the release `current` now names). Returns the services moved by a rolling
    replace; the others restart, the main service of a role with a standby by `handover`. A restart that systemd
    reports failed (a worker whose dependency preflight hit a slow Spaces call) is not the end: the unit's Restart=
    tries again, and readiness, which waits, decides (FM-500)."""
    rolled = []
    if lane == "platform":
        standby = standby_of(settings)
        for index, service in enumerate(settings["services"]):
            if rolling_possible(service, target):
                rolling_replace(service, target)
                rolled.append(service)
            elif index == 0 and standby and target is not None:
                handover(service, standby, release_id_of(target))
            else:
                subprocess.run(["systemctl", "restart", service], capture_output=True)
    for service in settings.get("reload", []) if lane == "platform" else settings.get("lane_reload", {}).get(lane, []):
        subprocess.run(["systemctl", "reload", service], check=True)
    return rolled


def locked():
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    handle = open(LOCK, "w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        fail("another fm-release operation is running")
    return handle


# ------------------------------------------------------------------------------------------------ commands

def cmd_assemble(lane, sha, previous_name):
    """A release staged from the previous one: hard-link it, then apply the changed files (a tar on stdin, with the
    deleted paths listed in its .dev-push-deleted). `finish --previous` then reads only what changed."""
    if not SHA.match(sha) or not SHA.match(previous_name):
        fail("bad release name")
    releases, _ = lane_dirs(lane)
    previous = releases / previous_name
    if not (previous / RECEIPT).is_file():
        fail(f"{previous} was not staged by the router")
    staging = releases / f"{sha}.staging"
    shutil.rmtree(staging, ignore_errors=True)
    subprocess.run(["cp", "-al", str(previous), str(staging)], check=True)
    for rel in (*HOST_PATHS, RECEIPT, "channels-release.json"):
        path = staging / rel
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
        elif path.exists() or path.is_symlink():
            path.unlink()
    # New files replace their links (--unlink-first) so the previous release is never written through.
    result = subprocess.run(["tar", "-x", "--unlink-first", "-C", str(staging)], stdin=sys.stdin.buffer, capture_output=True)
    if result.returncode != 0:
        fail(f"tar: {result.stderr.decode(errors='replace')[-500:]}")
    deleted = staging / ".dev-push-deleted"
    removed = 0
    if deleted.is_file():
        for rel in deleted.read_text().splitlines():
            path = (staging / rel)
            if rel and str(path.resolve()).startswith(str(staging.resolve()) + "/") and (path.is_file() or path.is_symlink()):
                path.unlink()
                removed += 1
        deleted.unlink()
    out({"ok": True, "staging": str(staging), "removed": removed})


def cmd_finish(lane, sha, previous_name=None):
    if not SHA.match(sha):
        fail("bad sha")
    releases, link = lane_dirs(lane)
    staging = releases / f"{sha}.staging"
    target = releases / sha
    if not staging.is_dir():
        fail(f"nothing staged at {staging}")
    manifest = json.load(sys.stdin)
    want_files = {rel: list(entry) for rel, entry in manifest["files"].items()}
    trust = releases / previous_name if previous_name and SHA.match(previous_name) and (releases / previous_name / RECEIPT).is_file() else None
    files, links = walk(staging, trust)
    for rel, entry in files.items():  # unchanged links into the verified previous release
        if entry[0] is None and rel in want_files:
            entry[0] = want_files[rel][0]
    want_links = manifest.get("links", {})
    extra = sorted(set(files) - set(want_files))[:20]
    missing = sorted(set(want_files) - set(files))[:20]
    wrong = sorted(rel for rel in set(files) & set(want_files) if files[rel][0] != want_files[rel][0])[:20]
    if extra or missing or wrong or links != want_links:
        fail("staged tree differs from the manifest", extra=extra, missing=missing, wrong=wrong, links=sorted(set(links) ^ set(want_links))[:20])
    digest = tree_digest(files, links)
    if manifest.get("tree_sha256") and digest != manifest["tree_sha256"]:
        fail("tree digest mismatch", digest=digest)
    current = current_release(link)
    if lane == "platform" and current:
        for rel in HOST_PATHS:  # runtime data travels with the running release, as it always has
            source, dest = current / rel, staging / rel
            if source.is_dir() and not dest.exists():
                subprocess.run(["cp", "-a", str(source), str(dest)], check=True)
    subprocess.run(["chown", "--reference", str(current or releases), str(staging)], check=False)
    receipt = {"release_id": manifest.get("release_id"), "lane": lane, "sha": sha, "tree_sha256": digest, "files": len(files), "staged_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "router": True}
    (staging / RECEIPT).write_text(json.dumps(receipt, indent=1))
    if target.exists():
        try:
            old = json.loads((target / RECEIPT).read_text())
        except Exception:  # noqa: BLE001
            old = {}
        if old.get("tree_sha256") == digest:
            shutil.rmtree(staging)
            out({"ok": True, "release": str(target), "reused": True, "tree_sha256": digest})
        if current and current == target.resolve():
            fail(f"{target} is the running release with a different tree; refusing to replace it")
        target.rename(releases / f"{sha}-replaced-{int(time.time())}")
    staging.rename(target)
    out({"ok": True, "release": str(target), "tree_sha256": digest, "files": len(files)})


def cmd_activate(lane, sha, expect, wait_jobs, keep_server=False):
    """keep_server: the release changes no server code (it keeps the running release's RELEASE_ID), so only `current`
    and PHP move; Node keeps running, which is the release it would restart into."""
    if not SHA.match(sha):
        fail("bad sha")
    handle = locked()
    settings = config()
    releases, link = lane_dirs(lane)
    target = releases / sha
    if not (target / RECEIPT).is_file():
        fail(f"{target} was not staged by the router")
    previous = current_release(link)
    if previous == target.resolve() and lane == "platform" and AWAITING.is_file():
        # A held-out node built from an image that already has this release: start it and let it join.
        subprocess.run(["systemctl", "enable", "--now", *AWAITING.read_text().split()], check=False)
        restart(lane, settings)
        error = wait_ready(release_id_of(target), READY_TIMEOUT)
        if error:
            fail(f"held-out node not ready on {sha}: {error}")
        AWAITING.unlink()
        out({"ok": True, "release": sha, "previous": previous.name, "joined": True, "reused": True})
    if previous == target.resolve():
        error = wait_ready(release_id_of(target), 30) if lane == "platform" else None
        out({"ok": error is None, "reused": True, "previous": previous.name, "error": error}, 0 if error is None else 1)
    if expect and expect != "-" and (previous is None or previous.name != expect):
        fail(f"current release is {previous.name if previous else None}, not {expect}", previous=previous.name if previous else None)
    keep_server = keep_server and lane == "platform" and previous is not None and release_id_of(previous) == release_id_of(target) and not AWAITING.is_file()
    if lane == "platform" and not keep_server:
        deadline = time.time() + wait_jobs
        while running_jobs() > 0:
            if time.time() > deadline:
                fail("worker has running jobs", busy=True, previous=previous.name if previous else None)
            time.sleep(5)
    swap(link, target)
    rolled = []
    try:
        if keep_server:
            for service in settings.get("reload", []):
                subprocess.run(["systemctl", "reload", service], check=True)
            error = wait_ready(release_id_of(target), 15)
        else:
            rolled = restart(lane, settings, target)
            error = wait_ready(release_id_of(target), READY_TIMEOUT) if lane == "platform" else None
        if error:
            raise RuntimeError(error)
    except StandbyNotReady as exc:
        # Nothing that serves moved: put `current` and the standby back, and leave the main service alone.
        standby = standby_of(settings)
        if previous:
            swap(link, previous)
            subprocess.run(["systemctl", "restart", standby], capture_output=True)
            for service in settings.get("reload", []):
                subprocess.run(["systemctl", "reload", service], check=False)
            back = wait_answers(standby, release_id_of(previous), STANDBY_TIMEOUT)
            fail(f"activation failed: {exc}", rolled_back=True, main_restarted=False, standby_error=back, previous=previous.name)
        fail(f"activation failed: {exc}", rolled_back=False)
    except Exception as exc:  # noqa: BLE001
        reason = str(exc)
        if previous:
            swap(link, previous)
            try:
                restart(lane, settings, previous)
            except Exception:  # noqa: BLE001  a rolling replace back that failed: restart instead
                restart(lane, settings)
            back = wait_ready(release_id_of(previous), READY_TIMEOUT) if lane == "platform" else None
            fail(f"activation failed: {reason}", rolled_back=back is None, rollback_error=back, previous=previous.name)
        fail(f"activation failed: {reason}", rolled_back=False)
    joined = False
    if lane == "platform" and AWAITING.is_file():
        # A new pool node held out of rotation (deploy/digitalocean/dev-pool-user-data.sh) now runs the router's release.
        subprocess.run(["systemctl", "enable", "--now", *AWAITING.read_text().split()], check=False)
        AWAITING.unlink()
        joined = True
    handle.close()
    out({"ok": True, "release": sha, "previous": previous.name if previous else None, "joined": joined, "kept_server": keep_server, "rolling": rolled, "handover": HANDED})


def cmd_rollback(lane, sha):
    if "/" in sha or sha.startswith("."):
        fail("bad release name")
    handle = locked()
    releases, link = lane_dirs(lane)
    target = releases / sha
    if not target.is_dir():
        fail(f"no release {target}")
    swap(link, target)
    settings = config()
    try:
        restart(lane, settings, target)
    except Exception:  # noqa: BLE001  a rolling replace back that failed: restart instead
        restart(lane, settings)
    error = wait_ready(release_id_of(target), READY_TIMEOUT) if lane == "platform" else None
    handle.close()
    out({"ok": error is None, "release": sha, "error": error}, 0 if error is None else 1)


def cmd_status(lane, probe=None):
    settings = config()
    lanes = [lane] if lane else ["platform"] + sorted(p.name for p in (ROOT / "lanes").glob("*") if p.is_dir())
    result = {"ok": True, "role": settings.get("role"), "host": os.uname().nodename, "lanes": {}, "awaiting_release": AWAITING.is_file()}
    for name in lanes:
        releases, link = lane_dirs(name)
        current = current_release(link)
        receipt = {}
        if current and (current / RECEIPT).is_file():
            receipt = json.loads((current / RECEIPT).read_text())
        usage = shutil.disk_usage(releases) if releases.exists() else None
        stat = os.statvfs(releases) if releases.exists() else None
        result["lanes"][name] = {"current": current.name if current else None, "receipt": receipt, "releases": str(releases),
                                 "free_bytes": usage.free if usage else None, "free_inodes": stat.f_favail if stat else None}
    if probe and SHA.match(probe) and lane:
        releases, _ = lane_dirs(lane)
        result["probe"] = {name: {"exists": (releases / name).is_dir(), "router": (releases / name / RECEIPT).is_file()} for name in (probe, probe + "-dp")}
    lsattr = subprocess.run(["lsattr", "-d", str(ROOT)], capture_output=True, text=True).stdout.split()
    result["sealed"] = bool(lsattr) and "i" in lsattr[0].replace("I", "")
    out(result)


def cmd_tree(lane):
    _, link = lane_dirs(lane)
    current = current_release(link)
    files, links = walk(current)
    out({"ok": True, "release": current.name, "tree_sha256": tree_digest(files, links), "files": files, "links": links})


def cmd_prune(lane, keep, days):
    handle = locked()
    releases, link = lane_dirs(lane)
    current = current_release(link)
    keepers = {current.name} if current else set()
    # A release that kept the server leaves Node running in an older release directory: never remove that one.
    for service in config().get("services", []):
        pid = main_pid(service)
        try:
            cwd = pathlib.Path(os.readlink(PROC / pid / "cwd"))
            if releases in cwd.parents:
                keepers.add(cwd.relative_to(releases).parts[0])
        except (OSError, ValueError):
            pass
    candidates = sorted((p for p in releases.iterdir() if p.is_dir() and re.match(r"^[0-9a-f]{40}", p.name)), key=lambda p: p.stat().st_mtime, reverse=True)
    newest = {p.name for p in candidates[:keep]}
    cutoff = time.time() - days * 86400
    removed = []
    for path in candidates:
        if path.name in keepers or path.name in newest or path.stat().st_mtime > cutoff:
            continue
        if current and path.resolve() == current:
            continue
        shutil.rmtree(path, ignore_errors=True)
        removed.append(path.name)
    handle.close()
    out({"ok": True, "removed": len(removed), "kept": len(candidates) - len(removed)})


def cmd_publish():
    status_dir = config().get("status_dir")
    if not status_dir:
        fail("this role does not hold the router status")
    data = sys.stdin.buffer.read(4 * 1024 * 1024 + 1)
    if len(data) > 4 * 1024 * 1024:
        fail("status document too large")
    json.loads(data)
    target = pathlib.Path(status_dir) / "status.json"
    temp = target.with_name("status.json.tmp")
    temp.write_bytes(data)
    os.chmod(temp, 0o644)
    os.replace(temp, target)
    out({"ok": True, "bytes": len(data)})


def cmd_check(lane, name):
    """php -l / node --check on files of a staged or active release; the paths (a JSON list) come on stdin."""
    if not SHA.match(name):
        fail("bad release name")
    releases, _ = lane_dirs(lane)
    root = releases / name
    if not root.is_dir():
        fail(f"no release {root}")
    problems = []
    for rel in json.load(sys.stdin)[:500]:
        target = (root / rel).resolve()
        if not str(target).startswith(str(root.resolve()) + "/") or not target.is_file():
            continue
        command = ["php", "-l", str(target)] if rel.endswith(".php") else ["node", "--check", str(target)] if rel.endswith((".js", ".mjs", ".cjs")) else None
        if not command:
            continue
        result = subprocess.run(command, capture_output=True, text=True, timeout=60)
        if result.returncode != 0:
            problems.append(f"{rel}: {(result.stdout + result.stderr).strip()[-800:]}")
    out({"ok": not problems, "output": "\n".join(problems)}, 0 if not problems else 1)


GUARD_BANNER = pathlib.Path("/etc/ssh/dev-push-banner")
GUARD_SSHD = pathlib.Path("/etc/ssh/sshd_config.d/60-dev-push-banner.conf")
GUARD_TEXT = """\
=== dev.1m8.ai takes releases only from the dev push router ===
Per-task rollout scripts (prepare/rollout/deploy/ship/integrate) no longer work: /opt/firstmeasure is sealed.
To ship to dev: commit, then from any checkout of the firstmeasure repo (Git Bash or Linux), even one without
tools/dev-push:
  git fetch dev-sync-droplet:/home/dev/router/firstmeasure.git codex/consolidated-firstmeasure-20260923 && mkdir -p ~/.dev-push && git archive FETCH_HEAD tools/dev-push | tar -x -C ~/.dev-push && node ~/.dev-push/tools/dev-push/submit.mjs --wait
It queues your HEAD, merges it onto canonical, releases it to every dev role and prints `live` or why it was
rejected. Measure editor files go to their own lane automatically. Read docs/architecture/dev-lanes.md.
"""


def cmd_guard(on):
    """Root only (not the router key): seal /opt/firstmeasure and show every SSH client the one way to ship, or undo it."""
    if on:
        GUARD_BANNER.write_text(GUARD_TEXT)
        # Root logins only: that is what rollout scripts used; the live layer's restricted account stays quiet.
        GUARD_SSHD.write_text(f"Match User root\n    Banner {GUARD_BANNER}\n")
    else:
        GUARD_SSHD.unlink(missing_ok=True)
    check = subprocess.run(["sshd", "-t"], capture_output=True, text=True)
    if check.returncode != 0:
        GUARD_SSHD.unlink(missing_ok=True)
        fail(f"sshd -t failed; banner not installed: {check.stderr.strip()}")
    subprocess.run(["systemctl", "reload", "ssh"], check=False)
    seal(on)
    out({"ok": True, "guard": on})


def cmd_ssh():
    """Forced command for the router key: rsync into a staging directory, or one of the commands above."""
    original = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    argv = shlex.split(original)
    if not argv:
        fail("no command")
    if argv[0] == "rsync":
        if argv[1:2] != ["--server"] or "--sender" in argv or any(a.startswith(("--remove-source", "--rsync-path")) for a in argv):
            fail("only rsync uploads are allowed")
        dest = os.path.normpath(argv[-1])
        platform_root = str(lane_dirs("platform")[0])
        lane_match = re.match(r"^/opt/firstmeasure/lanes/([a-z][a-z0-9-]{1,31})/releases/[0-9a-f]{40}(-dp)?\.staging$", dest)
        platform_match = dest.startswith(platform_root + "/") and re.search(r"/[0-9a-f]{40}(-dp)?\.staging$", dest)
        if not (lane_match or platform_match):
            fail(f"rsync destination {dest} is not a staging directory")
        for arg in argv:
            if arg.startswith("--link-dest="):
                link_dest = os.path.normpath(arg.split("=", 1)[1])
                if not link_dest.startswith(str(ROOT) + "/"):
                    fail("link-dest outside /opt/firstmeasure")
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        os.execvp("rsync", argv)
    if argv[0] in ("fm-release", "/usr/local/sbin/fm-release"):
        argv = argv[1:]
    if not argv or argv[0] not in ("finish", "assemble", "activate", "rollback", "status", "tree", "prune", "publish", "check"):
        fail(f"command not allowed: {original[:80]}")
    main(argv)


def main(argv):
    if not argv:
        fail(__doc__)
    command, rest = argv[0], argv[1:]

    def option(name, default):
        if name in rest:
            index = rest.index(name)
            value = rest[index + 1]
            del rest[index:index + 2]
            return value
        return default

    if command == "ssh":
        return cmd_ssh()
    if command == "finish":
        previous = option("--previous", None)
        return cmd_finish(rest[0], rest[1], previous)
    if command == "assemble":
        return cmd_assemble(rest[0], rest[1], rest[2])
    if command == "activate":
        expect = option("--expect", "-")
        wait_jobs = int(option("--wait-jobs", "600"))
        keep_server = "--keep-server" in rest
        rest = [item for item in rest if item != "--keep-server"]
        return cmd_activate(rest[0], rest[1], expect, wait_jobs, keep_server)
    if command == "rollback":
        return cmd_rollback(rest[0], rest[1])
    if command == "status":
        probe = option("--probe", None)
        return cmd_status(rest[0] if rest else None, probe)
    if command == "tree":
        return cmd_tree(rest[0] if rest else "platform")
    if command == "prune":
        keep = int(option("--keep", "10"))
        days = float(option("--days", "3"))
        return cmd_prune(rest[0] if rest else "platform", keep, days)
    if command == "publish":
        return cmd_publish()
    if command == "check":
        return cmd_check(rest[0], rest[1])
    if command == "guard":
        return cmd_guard(rest[0] == "on")
    if command == "seal":
        seal(rest[0] == "on")
        out({"ok": True, "sealed": rest[0] == "on"})
    fail(f"unknown command {command}")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        fail(f"{type(exc).__name__}: {exc}")

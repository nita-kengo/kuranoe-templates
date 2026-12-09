#!/usr/bin/env python3
"""Kuranoe VPS delivery. Run under the application's unprivileged systemd user."""
import argparse
import datetime
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

SHA = r"[0-9a-f]{40}"
MIB = 1024 * 1024
LIMIT = 256 * MIB


class Hold(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Hold(reason)


def stamp():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_json(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as out:
        json.dump(data, out, sort_keys=True)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)
    sync_dir(path.parent)


def read_json(path):
    return json.loads(path.read_text())


def sha256(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def validate(c):
    for key, pattern in {
        "app": r"[a-z][a-z0-9-]{1,48}", "unit": r"[a-z][a-z0-9-]+\.service",
        "repository": r"[A-Za-z0-9_-]+/[A-Za-z0-9_-][A-Za-z0-9_.-]*",
        "branch": r"[A-Za-z0-9_-]+", "workflow": r"[A-Za-z0-9_-]+\.ya?ml",
        "artifact": r"[A-Za-z0-9_-]+", "storage": r"[A-Za-z0-9_-]+"
    }.items():
        require(re.fullmatch(pattern, c[key]), "invalid-profile")
    for k in ("repository_id", "workflow_id", "health_port"):
        require(type(c[k]) is int and c[k] > 0, "invalid-profile")
    require(1024 <= c["health_port"] <= 65535, "invalid-port")
    return c


def run(cmd, timeout=90, output=subprocess.PIPE):
    env = dict(os.environ, GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1")
    try:
        p = subprocess.run(cmd, stdout=output, stderr=subprocess.DEVNULL, timeout=timeout,
                           stdin=subprocess.DEVNULL, env=env, check=True)
        return p.stdout
    except (OSError, subprocess.SubprocessError) as e:
        raise Hold("command-" + Path(cmd[0]).name) from e


class GitHub:
    def __init__(self, config):
        self.c = config

    def api(self, suffix, output=subprocess.PIPE):
        return run(["gh", "api", "--hostname", "github.com", "--method", "GET",
                    "repos/" + self.c["repository"] + "/" + suffix], 180, output)

    def get(self, suffix):
        return json.loads(self.api(suffix))

    def latest(self):
        c = self.c
        runs = self.get("actions/workflows/%s/runs?event=push&branch=%s&per_page=1" %
                        (c["workflow_id"], c["branch"]))["workflow_runs"]
        require(len(runs) == 1, "missing-run")
        r = runs[0]
        require(r["workflow_id"] == c["workflow_id"] and r["event"] == "push"
                and r["head_branch"] == c["branch"]
                and r["path"] == ".github/workflows/" + c["workflow"]
                and r["repository"]["id"] == r["head_repository"]["id"] == c["repository_id"]
                and re.fullmatch(SHA, r["head_sha"]) and type(r["id"]) is int, "wrong-source")
        require(r["status"] == "completed" and r["conclusion"] == "success", "build-not-ready")
        return r["head_sha"], r["id"]

    def download(self, old, new, rid, dest):
        compare = self.get("compare/%s...%s?per_page=1" % (old, new))
        require(compare["status"] == "ahead" and compare["merge_base_commit"]["sha"] == old,
                "not-an-upgrade")
        c = self.c
        items = self.get("actions/runs/%d/artifacts?per_page=100" % rid)
        found = [x for x in items["artifacts"] if x["name"] == c["artifact"]]
        require(items["total_count"] <= 100 and len(found) == 1, "ambiguous-artifact")
        item = found[0]
        require(item["expired"] is False and type(item["id"]) is int
                and 0 < item["size_in_bytes"] <= LIMIT and
                re.fullmatch(r"sha256:[0-9a-f]{64}", item.get("digest") or ""), "artifact-unavailable")
        with dest.open("xb") as out:
            self.api("actions/artifacts/%d/zip" % item["id"], out)
        require(dest.stat().st_size == item["size_in_bytes"] and
                "sha256:" + sha256(dest) == item["digest"], "zip-digest")


def unpack(c, archive, stage, revision):
    app, filename = c["app"], c["artifact"] + ".tar.gz"
    bundle = stage / filename
    with zipfile.ZipFile(archive) as z:
        require(sorted(z.namelist()) == sorted([filename, "SHA256SUMS"]), "zip-members")
        require(z.getinfo(filename).file_size <= LIMIT and z.getinfo("SHA256SUMS").file_size < 512,
                "zip-size")
        with z.open(filename) as src, bundle.open("xb") as dst:
            shutil.copyfileobj(src, dst)
        require(z.read("SHA256SUMS").decode().strip() == sha256(bundle) + "  " + filename,
                "bundle-digest")
    total, names = 0, set()
    with tarfile.open(bundle, "r:gz") as tar:
        for entry in tar:
            p = Path(entry.name)
            require(p.parts and p.parts[0] == app and ".." not in p.parts and p not in names
                    and (entry.isfile() or entry.isdir() or entry.issym()), "archive-layout")
            names.add(p)
            total += entry.size
            require(total <= 768 * MIB and len(names) <= 40000, "archive-size")
            if entry.issym():
                target = (stage / p.parent / entry.linkname).resolve()
                require(not os.path.isabs(entry.linkname) and target.is_relative_to(stage / app),
                        "link-destination")
            tar.extract(entry, stage, filter="data")
    root = stage / app
    require(root.is_dir() and not root.is_symlink(), "missing-root")
    for name in ("REVISION", "RELEASE.json", "SHA256SUMS", "deploy.sh", c["unit"]):
        require((root / name).is_file() and not (root / name).is_symlink(), "missing-metadata")
    require((root / "REVISION").read_text().strip() == revision, "revision-mismatch")
    require(read_json(root / "RELEASE.json") == {"contract": 1, "app": app, "storage": c["storage"]},
            "manual-migration-required")
    return root


class Service:
    def __init__(self, c):
        self.unit = c["unit"]
        self.port = c["health_port"]

    def ctl(self, *args):
        return run(["systemctl", "--user", *args, self.unit], timeout=100).decode().strip()

    def health(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            conn.request("GET", "/health")
            r = conn.getresponse()
            require(r.status == 200, "health-unavailable")
            data = json.loads(r.read(65536))
            require(data["ok"] is True and data["pid"] > 0 and
                    str(data["pid"]) == self.ctl("show", "-p", "MainPID", "--value"), "wrong-process")
            return data
        finally:
            conn.close()

    def wait(self, revision, seconds=100):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            try:
                h = self.health()
                if h["revision"] == revision and h["draining"] is True and h["busy"] is False:
                    return
            except (Hold, OSError, KeyError, ValueError, http.client.HTTPException):
                pass
            time.sleep(2)
        raise Hold("health-timeout")

    def stop(self):
        self.ctl("stop")

    def start(self):
        self.ctl("start")


class Updater:
    def __init__(self, config, home, service=None, source=None):
        self.c = validate(config)
        self.home = home
        self.root = home / ".local/share" / self.c["app"]
        self.releases = self.root / "releases"
        self.link = self.root / "current"
        self.pending = self.root / "deploy.pending.json"
        self.report = self.root / "deploy.status.json"
        self.pause = self.root / "deploy.pause"
        self.bad = self.root / "deploy.failed.json"
        self.service = service or Service(self.c)
        self.source = source or GitHub(self.c)
        self.stage = "initial"

    def current(self):
        require(self.link.is_symlink(), "no-installation")
        path = self.link.resolve(strict=True)
        require(path.parent == self.releases and re.fullmatch(SHA, path.name)
                and (path / "REVISION").read_text().strip() == path.name, "invalid-current")
        return path.name

    def record(self, result, revision="", candidate="", reason=""):
        event = dict(at=stamp(), app=self.c["app"], result=result, revision=revision,
                     candidate=candidate, reason=reason)
        if result not in ("unchanged", "paused"):
            with (self.root / "deploy.history.jsonl").open("a") as log:
                log.write(json.dumps(event) + "\n")
                log.flush()
                os.fsync(log.fileno())
        if self.report.exists() and result == "unchanged":
            previous = read_json(self.report)
            if previous.get("revision") == revision and previous.get("result") in ("installed", "restored"):
                event = previous
        event["checkedAt"] = stamp()
        write_json(self.report, event)
        print(json.dumps(event), flush=True)

    def point(self, revision):
        dest = self.releases / revision
        require(not dest.is_symlink() and (dest / "REVISION").read_text().strip() == revision,
                "release-not-found")
        with tempfile.TemporaryDirectory(dir=self.root) as work:
            link = Path(work) / "next"
            link.symlink_to(dest)
            os.replace(link, self.link)
        sync_dir(self.root)

    def clear_pending(self):
        self.pending.unlink()
        sync_dir(self.root)

    def recover(self, reason):
        info = read_json(self.pending)
        old, new = info["old"], info["new"]
        require(all(re.fullmatch(SHA, rev) for rev in (old, new)) and self.current() in (old, new),
                "recovery-conflict")
        if info["phase"] == "drain":
            self.clear_pending()
            self.record("deferred", old, new, reason)
            return
        require(info["phase"] == "switch", "unknown-phase")
        self.stage = "restore"
        self.service.stop()
        self.point(old)
        self.service.start()
        self.service.wait(old)
        write_json(self.bad, {"revision": new})
        self.record("restored", old, new, reason)
        self.clear_pending()

    def switch(self, old, new):
        self.stage = "drain"
        write_json(self.pending, dict(old=old, new=new, phase="drain"))
        try:
            self.service.wait(old, 180)
            require(not self.pause.exists() and self.current() == old, "paused-or-changed")
            self.stage = "switch"
            write_json(self.pending, dict(old=old, new=new, phase="switch"))
            self.service.stop()
            self.point(new)
            self.service.start()
            self.stage = "health"
            self.service.wait(new)
            self.record("installed", new)
            self.clear_pending()
            return True
        except Exception:
            self.recover(self.stage)
            return False

    def prepare(self, old, new, run_id):
        self.stage = "download"
        require(shutil.disk_usage(self.root).free > 1536 * MIB, "disk-space")
        with tempfile.TemporaryDirectory(dir=self.releases, prefix=".incoming-") as name:
            stage = Path(name)
            archive = stage / "download.zip"
            self.source.download(old, new, run_id, archive)
            self.stage = "verification"
            root = unpack(self.c, archive, stage, new)
            unit = self.c["unit"]
            installed = self.home / ".config/systemd/user" / unit
            require((root / unit).read_bytes() == installed.read_bytes() ==
                    (self.releases / old / unit).read_bytes(), "unit-change-requires-review")
            run(["bash", str(root / "deploy.sh"), "verify"])
            dest = self.releases / new
            if dest.exists():
                require(not dest.is_symlink() and (dest / "SHA256SUMS").read_bytes() ==
                        (root / "SHA256SUMS").read_bytes(), "release-conflict")
                run(["bash", str(dest / "deploy.sh"), "verify"])
            else:
                root.rename(dest)
                sync_dir(self.releases)

    def prune(self, old, new):
        # Only versions previously installed by this updater, never manual installations.
        history = self.root / "deploy.history.jsonl"
        known = set()
        for line in history.read_text().splitlines():
            e = json.loads(line)
            if e.get("result") == "installed":
                known.add(e["revision"])
        for rev in known - {old, new}:
            if not re.fullmatch(SHA, rev):
                continue
            path = self.releases / rev
            if path.is_dir() and not path.is_symlink() and self.current() == new:
                if (path / "REVISION").read_text().strip() == rev:
                    shutil.rmtree(path)

    def tick(self, check=False):
        old = new = ""
        try:
            self.stage = "preflight"
            if self.pending.exists():
                require(not check, "recovery-required")
                self.recover("interrupted")
                return False
            old = self.current()
            if self.pause.exists() and not check:
                self.record("paused", old)
                return True
            health = self.service.health()
            require(health.get("revision") == old and health.get("draining") is False,
                    "initial-install-required")
            self.stage = "discovery"
            new, rid = self.source.latest()
            if old == new:
                self.record("unchanged", old)
                return True
            if self.bad.exists() and read_json(self.bad)["revision"] == new:
                self.record("quarantined", old, new, "previously-failed")
                return False
            if check:
                self.record("available", old, new)
                return True
            self.prepare(old, new, rid)
            self.stage = "final-check"
            require(self.source.latest() == (new, rid) and self.current() == old and
                    not self.pause.exists(), "candidate-changed")
            require(self.service.health()["revision"] == old, "current-changed")
            if not self.switch(old, new):
                return False
            try:
                self.prune(old, new)
            except (OSError, ValueError, KeyError, Hold):
                print("Previous release cleanup deferred", file=sys.stderr)
            return True
        except Exception as err:
            reason = str(err) if isinstance(err, Hold) else type(err).__name__
            self.record("recovery-required" if self.pending.exists() else "deferred",
                        "" if self.pending.exists() else old, new, self.stage + "/" + reason)
            return False


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["run", "check", "pause", "resume", "status"])
    parser.add_argument("profile", type=Path)
    args = parser.parse_args()
    require(os.geteuid() != 0, "use-service-user")
    updater = Updater(read_json(args.profile), Path.home())
    require(updater.root.is_dir(), "missing-installation")
    if args.command == "status":
        print(json.dumps(dict(current=updater.current(), paused=updater.pause.exists(),
                              pending=updater.pending.exists(),
                              last=read_json(updater.report) if updater.report.exists() else None)))
        return 0
    if args.command == "pause":
        updater.pause.touch(mode=0o600)
        print("New updates paused. An active switch will finish or roll back.")
        return 0
    with (updater.root / "deploy.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Update already running")
            return 0
        if args.command == "resume":
            updater.pause.unlink(missing_ok=True)
            return 0
        return 0 if updater.tick(args.command == "check") else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Hold as e:
        sys.exit(str(e))

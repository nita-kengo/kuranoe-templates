import contextlib
import io
import json
from pathlib import Path
import shutil
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from deploy import GitHub, Hold, Updater, read_json, sha256, write_json

OLD, NEW = "a"*40, "b"*40
CONFIG = read_json(Path(__file__).with_name("threaddeck.json"))


class LocalSource:
    def __init__(self, archive):
        self.archive = archive

    def latest(self):
        return NEW, 2

    def download(self, old, new, rid, dest):
        shutil.copyfile(self.archive, dest)


class LocalService:
    def __init__(self, root):
        self.root = root
        self.calls = []
        self.down = set()

    def health(self):
        return dict(revision=(self.root / "current").resolve().name, draining=False)

    def stop(self):
        self.calls.append("stop")

    def start(self):
        self.calls.append("start")

    def wait(self, revision, seconds=100):
        assert (self.root / "deploy.pending.json").exists()
        assert self.health()["revision"] == revision
        self.calls.append("wait-" + revision[0])
        if revision in self.down:
            raise Hold("health-timeout")


class Tests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.root = self.home / ".local/share/threaddeck"
        self.old = self.root / "releases" / OLD
        self.old.mkdir(parents=True)
        (self.old / "REVISION").write_text(OLD)
        (self.root / "current").symlink_to(self.old)
        unit = CONFIG["unit"]
        (self.old / unit).write_text("service")
        user = self.home / ".config/systemd/user"
        user.mkdir(parents=True)
        (user / unit).write_text("service")
        self.service = LocalService(self.root)
        self.path = self.home / "artifact.zip"
        self.u = Updater(CONFIG, self.home, self.service, LocalSource(self.path))
        self.package()
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def package(self, rev=NEW, storage=CONFIG["storage"], unit="service"):
        root = self.home / "threaddeck"
        root.mkdir(exist_ok=True)
        (root / "REVISION").write_text(rev)
        (root / "deploy.sh").write_text('test "$1" = verify\n')
        (root / CONFIG["unit"]).write_text(unit)
        (root / "SHA256SUMS").write_text("test")
        write_json(root / "RELEASE.json", dict(contract=1, app="threaddeck", storage=storage))
        bundle = self.home / (CONFIG["artifact"] + ".tar.gz")
        with tarfile.open(bundle, "w:gz") as t:
            t.add(root, arcname="threaddeck")
        with zipfile.ZipFile(self.path, "w") as z:
            z.write(bundle, bundle.name)
            z.writestr("SHA256SUMS", sha256(bundle)+"  "+bundle.name+"\n")

    def test_install_and_repeat(self):
        self.assertTrue(self.u.tick())
        self.assertEqual(self.u.current(), NEW)
        self.assertTrue(self.u.tick())
        self.assertEqual(self.service.calls, ["wait-a", "stop", "start", "wait-b"])
        self.assertTrue(self.old.is_dir())
        self.assertFalse(self.u.pending.exists())

    def test_pause(self):
        self.u.pause.touch()
        self.assertTrue(self.u.tick())
        self.assertEqual(self.u.current(), OLD)
        self.assertEqual(self.service.calls, [])

    def test_check_only(self):
        self.assertTrue(self.u.tick(check=True))
        self.assertEqual(read_json(self.u.report)["result"], "available")
        self.assertEqual(self.service.calls, [])

    def test_drain_timeout_does_not_stop(self):
        self.service.down.add(OLD)
        self.assertFalse(self.u.tick())
        self.assertEqual(self.service.calls, ["wait-a"])
        self.assertFalse(self.u.pending.exists())

    def test_rollback_and_quarantine(self):
        self.service.down.add(NEW)
        self.assertFalse(self.u.tick())
        self.assertEqual(read_json(self.u.report)["result"], "restored")
        self.assertEqual(self.u.current(), OLD)
        self.assertFalse(self.u.tick())
        self.assertEqual(self.service.calls.count("start"), 2)
        self.assertEqual(read_json(self.u.report)["result"], "quarantined")

    def test_interruption_is_recoverable_without_github(self):
        write_json(self.u.pending, dict(phase="switch", old=OLD, new=NEW))
        self.u.source = None
        self.service.down.add(OLD)
        self.assertFalse(self.u.tick())
        self.assertTrue(self.u.pending.exists())
        self.service.down.clear()
        self.assertFalse(self.u.tick())
        self.assertFalse(self.u.pending.exists())
        self.assertEqual(self.u.current(), OLD)

    def test_reject_migration_revision_or_unit_change(self):
        for kwargs in (dict(storage="next"), dict(rev=OLD), dict(unit="different")):
            self.package(**kwargs)
            self.assertFalse(self.u.tick())
            self.assertEqual(self.service.calls, [])

    def test_newer_candidate_during_preparation(self):
        with patch.object(self.u.source, "latest", side_effect=[(NEW, 2), ("c"*40, 3)]):
            self.assertFalse(self.u.tick())
        self.assertEqual(self.service.calls, [])

    def test_zip_digest_mismatch(self):
        meta = {"name": CONFIG["artifact"], "size_in_bytes": self.path.stat().st_size,
                "digest": "sha256:"+"0"*64, "expired": False, "id": 3}
        responses = [dict(status="ahead", merge_base_commit={"sha": OLD}),
                     dict(total_count=1, artifacts=[meta])]
        source = GitHub(CONFIG)
        with patch.object(source, "get", side_effect=responses), patch.object(
                source, "api", side_effect=lambda _, stream: stream.write(self.path.read_bytes())):
            with self.assertRaisesRegex(Hold,"zip-digest"):
                source.download(OLD, NEW, 2, self.home / "fresh.zip")

    def test_only_completed_matching_push(self):
        source = GitHub(CONFIG)
        repo = dict(id=CONFIG["repository_id"])
        run = dict(workflow_id=CONFIG["workflow_id"], event="push", head_branch="main",
                   path=".github/workflows/"+CONFIG["workflow"], status="completed",
                   conclusion="success", repository=repo, head_repository=repo, head_sha=NEW, id=2)
        self.assertEqual(CONFIG["workflow_id"], 446645888)
        self.assertEqual(CONFIG["repository_id"], 1483215357)
        with patch.object(source, "get", return_value=dict(workflow_runs=[run])):
            self.assertEqual(source.latest(), (NEW, 2))
            source.get.assert_called_once_with("actions/workflows/threaddeck-monitor.yml/runs?event=push&branch=main&per_page=1")
            for key, value in (("workflow_id",440635852),("head_branch","dev"),("event","pull_request"),
                               ("status","in_progress"),("conclusion","failure"),
                               ("head_repository",dict(id=1))):
                with patch.dict(run,{key:value}), self.assertRaises(Hold):
                    source.latest()


if __name__ == "__main__":
    unittest.main()

"""Temporary-directory tests. These do not connect to or modify the real download host."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import uuid

spec = importlib.util.spec_from_file_location("publisher", Path(__file__).resolve().parents[2] / "distribution" / "activate-release.py")
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)


class ActivationTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="stella-publish-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / ".incoming").mkdir()

    def stage(self, version="1.2.3", contents=b"test installer, not executable"):
        token = str(uuid.uuid4())
        stage = self.root / ".incoming" / token
        stage.mkdir()
        values = {"downloads.json": json.dumps({"version": version}).encode(), "index.html": b"<h1>Stella</h1>",
                  f"releases/{version}/win/x64/test.exe": contents}
        files = []
        for name, data in values.items():
            path = stage / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            files.append({"path": name, "sha256": hashlib.sha256(data).hexdigest()})
        (stage / "release-inventory.json").write_text(json.dumps({"version": version, "files": files}), encoding="utf-8")
        return token, stage

    def test_atomic_publish_retains_previous_installer(self):
        token, _ = self.stage()
        self.assertEqual(publisher.activate(self.root, token)["status"], "published")
        token, _ = self.stage("1.2.4")
        publisher.activate(self.root, token)
        self.assertEqual(json.loads((self.root / "current/downloads.json").read_text())["version"], "1.2.4")
        self.assertTrue((self.root / "releases/1.2.3/win/x64/test.exe").is_file())

    def test_same_version_is_idempotent_only_for_identical_inventory(self):
        token, _ = self.stage()
        publisher.activate(self.root, token)
        token, _ = self.stage()
        self.assertEqual(publisher.activate(self.root, token)["status"], "already-published")
        token, _ = self.stage(contents=b"different")
        with self.assertRaisesRegex(ValueError, "strictly newer"):
            publisher.activate(self.root, token)

    def test_corrupted_upload_does_not_replace_current(self):
        token, _ = self.stage()
        publisher.activate(self.root, token)
        before = (self.root / "current").resolve()
        token, stage = self.stage("1.2.4")
        (stage / "index.html").write_text("corrupted")
        with self.assertRaisesRegex(ValueError, "corrupted"):
            publisher.activate(self.root, token)
        self.assertEqual((self.root / "current").resolve(), before)
        self.assertFalse((self.root / "releases/1.2.4").exists())

    def test_downgrade_is_rejected(self):
        token, _ = self.stage()
        publisher.activate(self.root, token)
        token, _ = self.stage("1.2.2")
        with self.assertRaisesRegex(ValueError, "strictly newer"):
            publisher.activate(self.root, token)

    def test_unlisted_files_and_path_traversal_are_rejected(self):
        token, stage = self.stage()
        (stage / "private-key").write_text("must not publish")
        with self.assertRaisesRegex(ValueError, "outside"):
            publisher.activate(self.root, token)
        token, stage = self.stage()
        (stage / "release-inventory.json").write_text(json.dumps({"version": "1.2.3", "files": [{"path": "../outside", "sha256": "a" * 64}]}))
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            publisher.activate(self.root, token)

    def test_immutable_artifact_cannot_be_overwritten(self):
        token, _ = self.stage()
        destination = self.root / "releases/1.2.3/win/x64/test.exe"
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"existing artifact")
        with self.assertRaisesRegex(ValueError, "immutable"):
            publisher.activate(self.root, token)
        self.assertEqual(destination.read_bytes(), b"existing artifact")

    def test_symlinked_upload_is_rejected(self):
        token, stage = self.stage()
        outside = self.root / "outside"
        outside.write_text("external")
        (stage / "index.html").unlink()
        (stage / "index.html").symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "Symlinks"):
            publisher.activate(self.root, token)


if __name__ == "__main__":
    unittest.main()

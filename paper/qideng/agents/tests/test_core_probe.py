"""Keep release and SDK probe verification separate, without network or framework installs."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))
import verify_world as verifier


class SdkProbeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.release = (BASE / "package.json").read_bytes()
        self.adapter = json.loads(self.release)
        self.sdk = self.root / "synthetic.tgz"

    def make_sdk(self, version):
        data = json.dumps({"name": "agent-mc-world", "version": version}).encode()
        with tarfile.open(self.sdk, "w:gz") as archive:
            manifest = tarfile.TarInfo("package/package.json")
            manifest.size = len(data)
            archive.addfile(manifest, io.BytesIO(data))
        return hashlib.sha256(self.sdk.read_bytes()).hexdigest()

    def test_probe_only_changes_disposable_manifest(self):
        digest = self.make_sdk(verifier.PROBE_VERSION)
        stage = self.root / "probe"
        with patch.object(verifier, "PROBE_SHA256", digest):
            verifier.prepare(stage, self.sdk, self.root, probe=True)
            with self.assertRaisesRegex(ValueError, "Unexpected SDK archive"):
                verifier.prepare(self.root / "release", self.sdk, self.root)
        candidate = json.loads((stage / "package.json").read_bytes())
        self.assertEqual(candidate["peerDependencies"]["agent-mc-world"], verifier.PROBE_VERSION)
        self.assertNotEqual(candidate["version"], self.adapter["version"])
        self.assertEqual((BASE / "package.json").read_bytes(), self.release)
        self.assertFalse((self.root / "release").exists())

    def test_default_stages_unchanged_release(self):
        digest = self.make_sdk(self.adapter["peerDependencies"]["agent-mc-world"])
        with patch.object(verifier, "EXPECTED", digest):
            verifier.prepare(self.root / "release", self.sdk, self.root)
        self.assertEqual((self.root / "release/package.json").read_bytes(), self.release)

    def test_probe_checks_package_identity_even_if_archive_matches(self):
        digest = self.make_sdk("0.0.0-unrelated")
        with patch.object(verifier, "PROBE_SHA256", digest):
            with self.assertRaisesRegex(ValueError, "SDK name or version"):
                verifier.prepare(self.root / "probe", self.sdk, self.root, probe=True)

    def test_probe_cannot_certify_a_published_bundle(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(BASE / "verify_world.py"), "--framework", str(self.root),
             "--sdk", str(self.sdk), "--probe-sdk", "--bundle", "unopened.tgz"],
            text=True, capture_output=True,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("cannot certify a release bundle", proc.stderr)

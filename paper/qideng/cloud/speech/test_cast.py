"""Synthetic integers only. No models or real voices required."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import server


class CastTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.path = self.root / "qiandeng.local.json"
        self.bank = {name: [[i] * 16 for _ in range(8)]
                     for i, name in enumerate(server.QIANDENG.values())}

    def test_six(self):
        self.assertEqual(server.CAST.keys(), server.QIANDENG.keys())
        self.assertEqual(6, len(self.bank))
        self.path.write_text(json.dumps(self.bank), "utf8")
        self.assertEqual(self.bank, server.load_cast(self.root))

    def test_invalid_entries(self):
        name, other, *_ = self.bank
        for value in [self.bank[other], [], {}, [[0] * 16] * 129, [[0] * 15] * 8,
                      *([[n] * 16] * 8 for n in (-1, 1024, True, 1.0, None, "1"))]:
            self.path.write_text(json.dumps({**self.bank, name: value}), "utf8")
            with self.assertRaises(ValueError):
                server.load_cast(self.root)

    def test_exact_keys_and_size(self):
        encoded = json.dumps(self.bank)
        for data in [encoded[:-1] + ', "extra":[]}', '{"a":1,"a":2}', '{}', '[]',
                     encoded + ' ' * 131072]:
            self.path.write_text(data, "utf8")
            with self.assertRaises(ValueError):
                server.load_cast(self.root)

    def test_cast_matches_roster_and_branch_shops(self):
        roles, branches, digests = server.catalog()
        self.assertEqual((40, 71, 111), (len(roles), sum(map(len, branches.values())), len(digests)))
        names = set(roles.values())
        self.assertEqual(len(names), 40)
        sky = set(server.QIANDENG)
        people = Path(__file__).resolve().parents[2] / "society/src/main/resources/people.yml"
        for line in people.read_text("utf8").splitlines():
            if line.startswith("  - "):
                role, *_, marker = json.loads(line[4:]).split("|")
                self.assertEqual(marker, "male" if role in server.MEN else "female")
                self.assertEqual(server.resolve(role, roles, branches), roles[role])
                sky.add(role)
        self.assertEqual(sky, server.ROLES)
        for shop, pool in branches.items():
            for i, voice in enumerate(pool):
                self.assertNotIn(voice, names)
                names.add(voice)
                for idx in (i, i+len(pool)):
                    self.assertEqual(server.resolve(f"{shop}_{idx:x}", roles, branches), voice)
        self.assertEqual(names, digests.keys())
        for key in ("", "s99", "s00_-1", "s00_abcd12345", "linxi_3", "r01_0", "qdj-public-glass-bead-seller"):
            with self.assertRaises(ValueError):
                server.resolve(key, roles, branches)

    def test_cast_rejects_wrong_gender_copied_roles_or_changed_codes(self):
        lines = Path(server.__file__).with_name("cast.tsv").read_text("utf8")
        manifest = self.root / "cast.tsv"
        for bad in (lines.replace("r01\t女", "r01\t男"), lines.replace("r02\t", "r01\t"),
                    lines.replace("r01\t女", "r01\t"), lines.splitlines()[0]):
            manifest.write_text(bad, "utf8")
            with self.assertRaises(ValueError):
                server.catalog(manifest)
        roles, branches, _ = server.catalog()
        bank = {name: [[i] * 16 for _ in range(8)] for i, name in enumerate(server.catalog()[2])}
        digest = lambda v: hashlib.sha256(json.dumps(v, separators=(",", ":")).encode()).hexdigest()
        ext = roles, branches, {k: digest(v) for k, v in bank.items()}
        self.path.write_text(json.dumps(bank), "utf8")
        self.assertEqual(server.load_cast(self.root, ext), bank)
        a, b = roles["r01"], roles["r02"]
        bank[a], bank[b] = bank[b], bank[a]
        self.path.write_text(json.dumps(bank), "utf8")
        with self.assertRaises(ValueError):
            server.load_cast(self.root, ext)

    def test_missing_fails_closed(self):
        with self.assertRaises(FileNotFoundError):
            server.load_cast(self.root)
        result = subprocess.run([sys.executable, "-I", "-B", server.__file__,
                                "tts-qiandeng", str(self.root)],
                                input=b"mia YWJj\n", capture_output=True, timeout=10)
        self.assertEqual((1, b"-\n", b""), (result.returncode, result.stdout, result.stderr))


if __name__ == "__main__":
    unittest.main()

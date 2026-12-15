"""Synthetic integers only. No models or real voices required."""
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

    def test_missing_fails_closed(self):
        with self.assertRaises(FileNotFoundError):
            server.load_cast(self.root)
        result = subprocess.run([sys.executable, "-I", "-B", server.__file__,
                                "tts-qiandeng", str(self.root)],
                                input=b"mia YWJj\n", capture_output=True, timeout=10)
        self.assertEqual((1, b"-\n", b""), (result.returncode, result.stdout, result.stderr))


if __name__ == "__main__":
    unittest.main()

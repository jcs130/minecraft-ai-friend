"""No game, accounts, remote connection or production files are needed."""
import copy
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parent))
import stage_retire as tool


OWNER, RUN, OTHER = (str(UUID(int=i)) for i in (1, 2, 3))


def encode(data):
    return json.dumps(data, ensure_ascii=False).encode("utf-8")


def make_ledger():
    evidence = {"actorUuid": OWNER, "runId": RUN, "policy": "bed_and_roof_v1",
                "startedAt": 10, "observedAt": 29, "ready": True}
    cert = {"assessmentId": "shelter_basic", "runId": RUN, "state": "submitted",
            "startedAt": 10, "submittedAt": 30, "marketToken": "", "promotion": {"index": 6},
            "proofs": {"shelter": evidence}, "measurements": {"houseChecks": copy.deepcopy(evidence)},
            "version": "frozen"}
    academy = {
        "grade": 7,
        "active": {"runId": OTHER, "definition": '{"id":"cooperation_basic"}', "state": "active"},
        "history": [copy.deepcopy(cert)],
        "certificates": {"shelter_basic": cert, "survey_basic": {"status": "旧证书"}},
        "unrelated": [1, 2, "hello"],
    }
    return {"schemaVersion": 1, "uniqueOwners": {}, "legacyPlayers": {},
            "players": {OWNER: {"academy": academy, "other": 31}, OTHER: {"other": 11}}}


class RetirementTest(unittest.TestCase):
    def setUp(self):
        self.data = make_ledger()
        self.academy = self.data["players"][OWNER]["academy"]
        self.cert = self.academy["certificates"]["shelter_basic"]

    def run_case(self):
        raw, status = tool.retire(encode(self.data), OWNER, RUN, 40)
        self.assertEqual(status, "retired")
        return json.loads(raw)

    def test_archive_only_one_course(self):
        expected = copy.deepcopy(self.data)
        academy = expected["players"][OWNER]["academy"]
        cert = academy["certificates"].pop("shelter_basic")
        academy["shelterRecheck"] = {
            "certificate": cert, "submittedAt": 30, "runId": RUN, "revokedAt": 40,
            "reason": "insufficient_shelter_evidence",
        }
        self.assertEqual(self.run_case(), expected)

    def test_exact_replay_keeps_bytes_and_time(self):
        archived = encode(self.run_case())
        self.assertEqual(tool.retire(archived, OWNER, RUN, 100), (archived, "already_retired"))

    def test_new_certificate_or_foreign_archive_remains_intact(self):
        for action in ("new", "wrong", "future"):
            data = self.run_case()
            academy = data["players"][OWNER]["academy"]
            if action == "new":
                academy["certificates"]["shelter_basic"] = {"runId": OTHER}
            elif action == "wrong":
                academy["shelterRecheck"]["runId"] = OTHER
            else:
                academy["shelterRecheck"]["revokedAt"] = 101
            with self.subTest(action=action), self.assertRaises(ValueError):
                tool.retire(encode(data), OWNER, RUN, 100)

    def test_retiring_matching_submitted_active_keeps_history(self):
        active = copy.deepcopy(self.cert)
        active.pop("assessmentId")
        active.pop("version")
        active["definition"] = '{"id":"shelter_basic"}'
        self.academy["active"] = active
        after = self.run_case()["players"][OWNER]["academy"]
        self.assertNotIn("active", after)
        self.assertEqual(after["history"], [self.cert])

    def test_conflicting_active_is_not_removed(self):
        for key, value in (("state", "ready"), ("definition", '{"id":"cooperation_basic"}'),
                           ("submittedAt", 31), ("definition", "null")):
            active = copy.deepcopy(self.cert)
            active.pop("assessmentId")
            active.pop("version")
            active.update(definition='{"id":"shelter_basic"}')
            active[key] = value
            self.academy["active"] = active
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.run_case()

    def test_no_active_is_ok(self):
        self.academy.pop("active")
        self.assertNotIn("active", self.run_case()["players"][OWNER]["academy"])

    def test_unguarded_target_refused(self):
        for owner, run in ((OTHER, RUN), (OWNER, OTHER), ("name", RUN), (OWNER, RUN.replace("-", ""))):
            with self.subTest(owner=owner, run=run), self.assertRaises(ValueError):
                tool.retire(encode(self.data), owner, run, 40)
        for key, value in (("assessmentId", "conquest_basic"), ("state", "ready"),
                           ("marketToken", "market"), ("submittedAt", 41), ("submittedAt", 28)):
            data = copy.deepcopy(self.data)
            data["players"][OWNER]["academy"]["certificates"]["shelter_basic"][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                tool.retire(encode(data), OWNER, RUN, 40)

    def test_mismatched_or_new_evidence_refused(self):
        for key, value in (("policy", "visual_v2"), ("ready", False), ("actorUuid", OTHER),
                           ("runId", OTHER), ("observedAt", 31), ("startedAt", 11)):
            data = copy.deepcopy(self.data)
            cert = data["players"][OWNER]["academy"]["certificates"]["shelter_basic"]
            cert["proofs"]["shelter"][key] = value
            cert["measurements"]["houseChecks"][key] = value
            with self.subTest(field=key), self.assertRaises(ValueError):
                tool.retire(encode(data), OWNER, RUN, 40)
        self.cert["measurements"]["houseChecks"]["actorUuid"] = OTHER
        with self.assertRaises(ValueError):
            self.run_case()

    def test_malformed_ledger_refused(self):
        raw = encode(self.data)
        for malformed in (b'{"schemaVersion":1,' + raw[1:], b'{"state": NaN,' + raw[1:],
                          b"[]", b"", b"{" + raw, raw.replace(b'"schemaVersion": 1', b'"schemaVersion": true')):
            with self.assertRaises(ValueError):
                tool.retire(malformed, OWNER, RUN, 40)

    def test_staging_exclusive_and_external(self):
        with TemporaryDirectory() as folder:
            home = Path(folder)
            here = home / "plugins" / "AgentFriend"
            here.mkdir(parents=True)
            src = here / "adventure-certificates.json"
            src.write_bytes(encode(self.data))
            dst = home / "candidate.json"
            for invalid in (src, here / "new.json", home / "bad.txt"):
                with self.assertRaises(ValueError):
                    tool.stage(src, invalid, OWNER, RUN)
            with self.assertRaises(ValueError):
                tool.stage(src, dst, OTHER, RUN)
            self.assertFalse(dst.exists())
            result = tool.stage(src, dst, OWNER, RUN)
            self.assertEqual(result["status"], "retired")
            if os.name != "nt":
                self.assertEqual(dst.stat().st_mode & 0o077, 0)
            contents = dst.read_bytes()
            self.assertNotEqual(contents, src.read_bytes())
            with self.assertRaises(FileExistsError):
                tool.stage(src, dst, OWNER, RUN)
            self.assertEqual(src.read_bytes(), encode(self.data))
            self.assertEqual(dst.read_bytes(), contents)


if __name__ == "__main__":
    unittest.main()

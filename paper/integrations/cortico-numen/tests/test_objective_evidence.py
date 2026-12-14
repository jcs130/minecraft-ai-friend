import json
from pathlib import Path
import sqlite3
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import objective_evidence as oe

NOW = 1700000000000
BODY = "00000000-0000-0000-0000-000000000001"
SERVER = "isolated"
REPORT = "/mycli journal --json"


class ObjectiveEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.execute("CREATE TABLE dispatch (id TEXT, body TEXT, action TEXT, receipt TEXT)")
        self.item = dict(sourceSystem="contract", sourceId="natural_site", itemId="contract:natural_site",
                         readOnly=True, journalState="in_progress", progress=0, target=10, remaining=10,
                         missingConditions=["进入任务指定的天然结构内部", "private"], title="private")
        self.row = dict(type="journal", schemaVersion=1, readOnly=True, subjectUuid=BODY, scope="self",
                        filter="all", page=1, storageUncertain=False, observedAt=NOW, items=[self.item])
        self.market = dict(type="MC_MARKET_STATUS", schemaVersion=1, task="natural_site",
                           phase="find_target", progress=0, target=10, remaining=10, command="private")

    def put(self, cmd=REPORT, *, row=None, body=BODY, stderr=False, **changes):
        rid = str(self.db.total_changes)
        a = dict(verb="command", request_id=rid, args=dict(line=cmd))
        line = ("MC_JOURNAL " if "journal" in cmd else "") + json.dumps(
            self.row if row is None else row, separators=(",", ":"), ensure_ascii=False)
        message = ('returned: {numen_command_receipt = {command = "' + cmd +
                   '", output = {}, result = 1}}\nstdout:\n' + ("\nstderr:\n" if stderr else "") + line)
        r = dict(request_id=rid, verb="command", status="completed", terminal=True,
                 data=dict(id=rid, state="partial", message=json.dumps(dict(message=message, success=True))),
                 text=message)
        r.update(changes)
        self.db.execute("INSERT INTO dispatch VALUES (?,?,?,?)", (rid, body, json.dumps(a), json.dumps(r)))

    def project(self):
        with patch.object(oe.time, "time", return_value=NOW / 1000):
            return oe.read_objective_evidence(SimpleNamespace(db=self.db), BODY, SERVER)

    def live(self, cmd=REPORT, **kw):
        self.put(cmd, **kw)
        rid, raw = self.db.execute("SELECT id, receipt FROM dispatch ORDER BY rowid DESC LIMIT 1").fetchone()
        action = SimpleNamespace(verb="command", args={"line":cmd}, request_id=rid)
        with patch.object(oe.time,"time",return_value=NOW / 1000):
            return oe.live_objectives(action,json.loads(raw),BODY,SERVER)

    def test_current_report_has_instance_and_only_structured_objectives(self):
        self.row.update(counts={"accepted":1,"sourcesPending":0}, pages=1)
        self.item.update(taskKey="contract:natural_site:test1",runId="test1")
        sample=self.live()
        self.assertFalse(sample["partial"])
        self.assertEqual(sample["objectives"], [dict(key="contract:natural_site",
            instance="contract:natural_site:test1",phase="active",progress=0,target=10,
            observedAt=NOW,missing=["natural_structure_interior"])])
        for forbidden in ("private",BODY,"/mycli"):
            self.assertNotIn(forbidden, json.dumps(sample))
        self.item.update(runId="test2")
        self.assertEqual(self.live()["objectives"],[])
        self.item.update(taskKey="contract:natural_site:test2",journalState="ready_to_turn_in")
        self.assertEqual(self.live()["objectives"][0]["phase"],"deliver")
        self.item.update(expiresAt=NOW)
        self.assertEqual(self.live()["objectives"],[])

    def test_current_report_rejects_foreign_stale_uncertain_and_duplicate(self):
        self.item.update(taskKey="contract:natural_site:test1", runId="test1")
        self.row.update(counts={"accepted":1,"sourcesPending":0})
        for field,value in [("subjectUuid","other"),("observedAt",NOW-120001),("scope","public"),
                            ("items",[self.item,self.item]),("counts",{"sourcesPending":1})]:
            self.assertIsNone(self.live(row={**self.row,field:value}), field)
        self.assertIsNone(self.live(request_id="other"))
        self.assertIsNone(self.live(status="unknown"))
        self.assertIsNone(self.live(stderr=True))

    def test_detail_alone_cannot_create_a_job_or_transfer_free_text(self):
        sample=self.live("/mycli guild status",row=self.market)
        self.assertEqual(sample,dict(kind="detail",key="contract:natural_site",phase="find_target",progress=0,target=10))
        self.assertIsNone(self.live("/mycli guild status",row={**self.market,"remaining":1}))


    def test_read_only_projection(self):
        self.put()
        self.put("/mycli guild status", row=self.market)
        self.db.execute("PRAGMA query_only=ON")
        result = self.project()
        self.assertEqual(result["blockers"], ["find_target", "natural_structure_interior"])
        self.assertTrue(result["stale"])
        self.assertEqual(result["scope"], "historical")
        self.assertEqual(result["objectives"][0]["remaining"], 10)
        for sensitive in ("private", BODY, "/mycli"):
            self.assertNotIn(sensitive, json.dumps(result))

    def test_no_cross_scope(self):
        self.put(body="another")
        self.assertEqual(self.project(), {})
        for k, v in [("subjectUuid", "other"), ("serverId", "other"), ("readOnly", False),
                     ("scope", "public"), ("schemaVersion", True), ("storageUncertain", True),
                     ("observedAt", NOW+1), ("observedAt", NOW-86400001)]:
            self.put(row={**self.row, k: v})
            self.assertEqual(self.project(), {}, k)

    def test_do_not_fall_back_past_ambiguous_newer_read(self):
        for fields in ({"status":"unknown"}, {"request_id":"cross"}, {"terminal":False}, {"stderr":True},
                       {"text":"MC_JOURNAL " + json.dumps(self.row)}, {"data":{}}):
            self.put()
            self.put(**fields)
            self.assertEqual(self.project(), {}, fields)

    def test_only_open_self_tasks_and_valid_ids(self):
        for state in ("available", "reference", "linked", "cancelled", "completed", "expired", "failed"):
            self.item["journalState"] = state
            self.put()
            self.assertEqual(self.project(), {})
        self.item.update(journalState="in_progress", expiresAt=NOW)
        self.put()
        self.assertEqual(self.project(), {})
        self.item.update(expiresAt=NOW+1, sourceId="/mycli claim")
        self.put()
        self.assertEqual(self.project(), {})

    def test_incompatible_secondary_status_ignored(self):
        for key, val in [("task","other"), ("progress",1), ("phase","private")]:
            self.put()
            self.put("/mycli guild status", row={**self.market,key:val})
            self.assertEqual(self.project()["blockers"], ["natural_structure_interior"])

    def test_mutation_supersedes_old_report(self):
        self.put()
        self.put("/mycli guild claim")
        self.assertEqual(self.project(), {})

    def test_recent_rows_only(self):
        self.put()
        for _ in range(64):
            self.put("/mycli skills info")
        self.assertFalse(self.project())

    def test_no_scope_no_records(self):
        self.put()
        self.assertFalse(oe.read_objective_evidence(SimpleNamespace(db=self.db), BODY, ""))

if __name__ == "__main__":
    unittest.main()

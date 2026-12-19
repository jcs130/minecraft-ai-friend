import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

import sys

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tools" / "studio"))

import liveops_audit  # noqa: E402
import qa_smoke_plan  # noqa: E402


class LiveOpsAuditTest(unittest.TestCase):
    def test_server_log_and_resident_turns_audit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            log_path = root / "latest.log"
            log_path.write_text(
                "\n".join(
                    [
                        "[10:00:01] [Server thread/INFO]: [AgentFriend] Loaded 0.4.89",
                        "[10:00:05] [Server thread/WARN]: Can't keep up! Is the server overloaded?",
                        "[10:00:08] [Server thread/WARN]: 啊啊啊啊啊啊啊，小小墨头脑风暴了！！！请检查服务器是否过载！已宕机 5200毫秒！",
                        "[10:01:12] [Server thread/ERROR]: [AgentFriend] Failed query for 7943b0de-2be0-452f-9215-21751ff43f3b code 500",
                        "[10:01:19] [Server thread/ERROR]: [AgentFriend] Failed query for 9619bb4a-ca48-4b4b-a001-a8334478ec16 code 503",
                    ]
                ),
                encoding="utf-8",
            )

            roster_path = root / "resident-roster.json"
            roster_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "residents": [
                            {
                                "characterId": "cid-dengya",
                                "displayName": "新手引路人·灯芽",
                                "body": {"residentId": "spawn-welcome-guide"},
                            },
                            {
                                "characterId": "cid-ajuan",
                                "displayName": "村庄说书人·阿卷",
                                "body": {"residentId": "storyteller-ajuan"},
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            db_path = root / "turns.sqlite3"
            conn = sqlite3.connect(db_path)
            conn.execute(
                """
                CREATE TABLE resident_turns (
                    event_id TEXT PRIMARY KEY,
                    character_id TEXT NOT NULL,
                    body_uuid TEXT NOT NULL,
                    speaker_uuid TEXT NOT NULL,
                    fingerprint TEXT NOT NULL,
                    received_at INTEGER NOT NULL,
                    decision TEXT,
                    outcome TEXT,
                    question TEXT,
                    answer TEXT,
                    reuse_context TEXT
                )
                """
            )
            sample_rows = [
                # Valid denial of 青穗里 -> no alert
                ("e1", "cid-ajuan", "b1", "s1", "f1", 1796800001000, "reply", "reply_delivered", "青穗里怎么走？", "千灯纪没有青穗里，别跑空啦。", None),
                # Hallucination of 青穗里 + boss typo -> 2 alerts
                ("e2", "cid-ajuan", "b1", "s1", "f2", 1796800002000, "reply", "reply_delivered", "青穗里和领主是谁？", "往北去青穗里打狗头人领主·伊尔凡格。", None),
                # Non-existent command -> 1 alert
                ("e3", "cid-ajuan", "b1", "s1", "f3", 1796800003000, "reply", "reply_delivered", "怎么查职业？", "试试 /mycli class info 查看。", None),
                # Onboarding guide leaking /mycli when human didn't ask for commands -> 1 alert
                ("e4", "cid-dengya", "b2", "s2", "f4", 1796800004000, "reply", "reply_delivered", "刚进服先做什么？", "先输入 /mycli intro 领取装备。", None),
                # Onboarding guide answering /mycli when explicitly asked -> no alert
                ("e5", "cid-dengya", "b2", "s2", "f5", 1796800005000, "reply", "reply_delivered", "我是 Agent，有什么指令？", "可以用 /mycli intro 开始。", None),
                # Warning user NOT to use /mycli class info -> no alert
                ("e6", "cid-ajuan", "b1", "s1", "f6", 1796800006000, "reply", "reply_delivered", "查职业用什么？", "记住了，没有 /mycli class info 这个指令哦，别输错了！", None),
                # Saying lack of coordinates for 黑旗林营 (not denying existence) -> no alert
                ("e7", "cid-ajuan", "b1", "s1", "f7", 1796800007000, "reply", "reply_delivered", "黑旗林营坐标？", "抱歉，我手头没有黑旗林营的具体坐标记录。", None),
                # Falsely denying skill points -> 1 alert
                ("e8", "cid-ajuan", "b1", "s1", "f8", 1796800008000, "reply", "reply_delivered", "技能点怎么加？", "千灯纪没有“技能点”分配机制。", None),
                # Player walked away (audience_changed) -> not a P1 delivery failure
                ("e9", "cid-ajuan", "b1", "s1", "f9", 1796800009000, "reply", "audience_changed", "", "", None),
            ]
            conn.executemany(
                "INSERT INTO resident_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                sample_rows,
            )
            conn.commit()
            conn.close()

            report = liveops_audit.build_report(
                log_path=log_path,
                turns_db=db_path,
                roster_path=roster_path,
                canon_path=None,
                since_hours=None,
            )

            self.assertEqual(report["status"], "ATTENTION")
            self.assertEqual(report["serverLog"]["levels"]["ERROR"], 2)
            self.assertEqual(report["serverLog"]["cantKeepUpCount"], 2)
            # Normalized UUID & numbers should merge the two AgentFriend errors into 1 signature
            self.assertEqual(report["serverLog"]["topErrors"][0]["count"], 2)

            rules = [f["rule"] for f in report["residentTurns"]["findings"]]
            self.assertEqual(
                sorted(rules),
                [
                    "boss_name_typo",
                    "nonexistent_command",
                    "onboarding_cli_leak",
                    "qingsuili_hallucination",
                    "skill_points_denial",
                ],
            )
            md = liveops_audit.render_markdown(report)
            self.assertIn("新手引路人·灯芽", md)
            self.assertIn("村庄说书人·阿卷", md)


class QaSmokePlanTest(unittest.TestCase):
    def test_route_contracts_length_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "paper/plugins/AgentFriend/resources/route-contracts.yml"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(
                "tasks:\n  ok:\n    description: 短描述正常。\n  too_long:\n    description: "
                + ("测" * 185)
                + "\n",
                encoding="utf-8",
            )
            res = qa_smoke_plan.check_route_contracts(root, max_chars=180)
            self.assertFalse(res.passed)
            self.assertIn("exceed 180 chars", res.detail)

    def test_real_repo_passes_static_suite(self):
        result = qa_smoke_plan.run_suite(REPO_ROOT, with_public_check=False)
        self.assertTrue(result["allPassed"], msg=json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    unittest.main()

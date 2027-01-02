import gzip
import json
import os
import re
from datetime import datetime
from pathlib import Path
import sqlite3
import tempfile
import unittest
import zipfile

import sys

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "tools" / "studio"))

import liveops_audit  # noqa: E402
import qa_smoke_plan  # noqa: E402


def _pin_mtime(path: Path, when: datetime) -> None:
    stamp = when.timestamp()
    os.utime(path, (stamp, stamp))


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
            self.assertIn("采样时间窗口：全量历史", md)

    def test_youer_signature_preservation_and_watchdog_collapse(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            log_path = root / "latest.log"
            watchdog_lines = [
                "[11:48:02] [Watchdog Thread/ERROR]: --- 请勿向 YOUER 报告此内容 - 这不是 bug 或崩溃 - 1.21.1-0aa81759 (MC: 1.21.1) ---",
                "[11:48:02] [Watchdog Thread/ERROR]: 服务器已 10 秒无响应！正在创建线程转储",
                "[11:48:02] [Watchdog Thread/ERROR]: ------------------------------",
                "[11:48:02] [Watchdog Thread/ERROR]: 服务器线程转储（在报告 Youer 之前请先在此查找插件）：",
                "[11:48:02] [Watchdog Thread/ERROR]: ------------------------------",
                "[11:48:02] [Watchdog Thread/ERROR]: 当前线程：Server thread",
                "[11:48:02] [Watchdog Thread/ERROR]: \tPID：159 | 挂起：false | 原生：false | 状态：TIMED_WAITING",
                "[11:48:02] [Watchdog Thread/ERROR]: \t堆栈：",
            ] + [
                f"[11:48:02] [Watchdog Thread/ERROR]: \t\tTRANSFORMER/minecraft@1.21.1/net.minecraft.world.level.Level.getChunk(Level.java:{400 + i})"
                for i in range(31)
            ] + [
                "[11:48:02] [Watchdog Thread/ERROR]: ------------------------------",
                "[11:48:02] [Watchdog Thread/ERROR]: --- 请勿向 YOUER 报告此内容 - 这不是 bug 或崩溃 ---",
                "[11:48:02] [Watchdog Thread/ERROR]: ------------------------------",
            ]
            self.assertEqual(len(watchdog_lines), 42)

            long_prefix = "Context " + ("segment_" * 30)
            log_lines = [
                "[00:00:51] [Server thread/WARN] [AgentFriend]: Resident combat projection pending for 00000000-0000-4000-8000-000000000001: java.lang.IllegalArgumentException: vortex_profile_not_ready",
                "[00:01:51] [Server thread/WARN] [AgentFriend]: Resident combat projection pending for 00000000-0000-4000-8000-000000000002: java.lang.IllegalArgumentException: vortex_profile_not_ready",
                f"[02:08:56] [Server thread/ERROR] [Bukkit]: [AgentFriend] {long_prefix} java.lang.IllegalStateException: structure_piece_limit",
                *watchdog_lines,
                "[11:48:05] [Server thread/INFO]: Server recovered",
            ]
            log_path.write_text("\n".join(log_lines), encoding="utf-8")

            report = liveops_audit.build_report(
                log_path=log_path, turns_db=None, roster_path=None, canon_path=None, since_hours=None
            )
            server_log = report["serverLog"]

            # Watchdog 42 lines collapse into 1 ERROR event + 1 normal AgentFriend ERROR = 2 total ERRORs.
            self.assertEqual(server_log["watchdogEvents"], 1)
            self.assertEqual(server_log["watchdogCollapsedLines"], 42)
            self.assertEqual(server_log["levels"]["ERROR"], 2)

            err_sigs = [item["signature"] for item in server_log["topErrors"]]
            self.assertTrue(any(s.startswith("[Watchdog]") and "无响应" in s for s in err_sigs), err_sigs)
            self.assertFalse(any("------------------------------" in s for s in err_sigs), err_sigs)
            self.assertTrue(
                any(s.startswith("[AgentFriend]") and "java.lang.IllegalStateException: structure_piece_limit" in s for s in err_sigs),
                err_sigs,
            )

            # Youer Log4j2 WARN preserves [AgentFriend] and full vortex_profile_not_ready without truncation.
            warn_sigs = server_log["topWarns"]
            self.assertEqual(len(warn_sigs), 1)
            self.assertEqual(warn_sigs[0]["count"], 2)
            self.assertIn("[AgentFriend]", warn_sigs[0]["signature"])
            self.assertIn("java.lang.IllegalArgumentException: vortex_profile_not_ready", warn_sigs[0]["signature"])

            md = liveops_audit.render_markdown(report)
            self.assertIn("看门狗转储事件：`1`（折叠 `42` 行）", md)
            self.assertIn("vortex_profile_not_ready", md)

    def test_resident_delivery_breakdown_and_window_display(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roster_path = root / "resident-roster.json"
            roster_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "residents": [
                            {
                                "characterId": "cid-qiyue",
                                "displayName": "试炼管理员·祁岳",
                                "body": {"residentId": "trial-platform-manager"},
                            },
                            {
                                "characterId": "cid-supply",
                                "displayName": "村庄补给商",
                                "body": {"residentId": "village-supplier"},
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
            now_ms = int(liveops_audit.time.time() * 1000)
            rows = [
                ("e1", "cid-qiyue", "b1", "s1", "f1", now_ms - 3600_000, "reply", "reply_delivered", "怎么开试炼？", "站上平台选难度即可。", None),
                ("e2", "cid-qiyue", "b1", "s1", "f2", now_ms - 3000_000, "reply", "reply_delivered", "有补给吗？", "旁边有补给箱。", None),
                ("e3", "cid-qiyue", "b1", "s1", "f3", now_ms - 2400_000, None, "backend_unavailable", None, None, None),
                ("e4", "cid-qiyue", "b1", "s1", "f4", now_ms - 1800_000, "reply", "audience_changed", "还在吗？", "", None),
                ("e5", "cid-supply", "b2", "s1", "f5", now_ms - 1200_000, None, "timed_out", None, None, None),
                ("e6", "cid-supply", "b2", "s1", "f6", now_ms - 600_000, "reply", "observed_reply", "有面包吗？", "柜台还有存货。", None),
                # Old record outside 24h window should be excluded
                ("e_old", "cid-supply", "b2", "s1", "f7", now_ms - 48 * 3600_000, "reply", "reply_delivered", "旧消息", "旧回复", None),
            ]
            conn.executemany("INSERT INTO resident_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
            conn.commit()
            conn.close()

            report = liveops_audit.build_report(
                log_path=None, turns_db=db_path, roster_path=roster_path, canon_path=None, since_hours=24
            )
            turns = report["residentTurns"]
            self.assertEqual(turns["totalTurns"], 6)
            self.assertEqual(turns["windowSinceHours"], 24)
            self.assertIsNotNone(turns["minReceivedAtUtc"])
            self.assertIsNotNone(turns["maxReceivedAtUtc"])

            by_name = {item["resident"]: item for item in turns["topResidents"]}
            self.assertEqual(by_name["试炼管理员·祁岳"]["turns"], 4)
            self.assertEqual(by_name["试炼管理员·祁岳"]["delivered"], 2)
            self.assertEqual(by_name["试炼管理员·祁岳"]["failed"], 1)
            self.assertEqual(by_name["试炼管理员·祁岳"]["other"], 1)
            self.assertEqual(by_name["试炼管理员·祁岳"]["outcomes"]["backend_unavailable"], 1)

            self.assertEqual(by_name["村庄补给商"]["turns"], 2)
            self.assertEqual(by_name["村庄补给商"]["delivered"], 1)
            self.assertEqual(by_name["村庄补给商"]["failed"], 1)
            self.assertEqual(by_name["村庄补给商"]["outcomes"]["timed_out"], 1)

            md = liveops_audit.render_markdown(report)
            self.assertIn("--since-hours=24", md)
            self.assertIn("| 居民 | 总轮次 | 已送达 | 失败 | 其他 | 结果明细 |", md)
            self.assertIn("backend_unavailable:1", md)
            self.assertIn("timed_out:1", md)

    def test_watchdog_fatal_preserved_info_ignored_and_consecutive_dumps_split(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_path = Path(tmp) / "latest.log"
            lines = [
                # Ordinary INFO line mentioning [Watchdog Thread/ERROR] in chat must NOT be treated as Watchdog.
                "[12:00:00] [Server thread/INFO]: <PlayerA> typed [Paper Watchdog Thread/ERROR] in chat",
                # Pure FATAL watchdog dump must increment FATAL, not ERROR.
                "[12:01:00] [Paper Watchdog Thread/FATAL]: --- DO NOT REPORT THIS ---",
                "[12:01:00] [Paper Watchdog Thread/FATAL]: The server has not responded for 10 seconds!",
                "[12:01:00] [Paper Watchdog Thread/FATAL]: \tat net.minecraft.server.MinecraftServer.tick(MinecraftServer.java:1)",
                # Back-to-back second watchdog dump with no intervening non-watchdog line must split into event #2.
                "[12:01:15] [Paper Watchdog Thread/ERROR]: The server has not responded for 25 seconds!",
                "[12:01:15] [Paper Watchdog Thread/ERROR]: \tat net.minecraft.server.MinecraftServer.tick(MinecraftServer.java:2)",
            ]
            log_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

            res = liveops_audit.analyze_server_log(log_path)
            self.assertEqual(res["watchdogEvents"], 2)
            self.assertEqual(res["watchdogCollapsedLines"], 5)
            self.assertEqual(res["levels"].get("INFO", 0), 1)
            self.assertEqual(res["levels"].get("FATAL", 0), 1)
            self.assertEqual(res["levels"].get("ERROR", 0), 1)
            self.assertEqual(res["firstTimestamp"], "12:00:00")
            self.assertEqual(res["lastTimestamp"], "12:01:15")
            self.assertIsNone(res["earliestLineAt"])
            report = liveops_audit.build_report(
                log_path=log_path,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=None,
            )
            self.assertEqual(report["serverLog"]["scope"], "single_file")
            self.assertEqual(report["serverLog"]["firstTimestamp"], "12:00:00")
            self.assertEqual(report["serverLog"]["lastTimestamp"], "12:01:15")
            md = liveops_audit.render_markdown(report)
            self.assertIn("`12:00:00` ~ `12:01:15`", md)
            self.assertNotIn("None ~ None", md)

    def test_same_display_name_distinct_character_ids_not_merged(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            roster_path = root / "roster.json"
            roster_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "residents": [
                            {"characterId": "cid-guard-1", "displayName": "巡逻卫兵", "body": {"residentId": "guard-1"}},
                            {"characterId": "cid-guard-2", "displayName": "巡逻卫兵", "body": {"residentId": "guard-2"}},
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
            now_ms = int(liveops_audit.time.time() * 1000)
            conn.executemany(
                "INSERT INTO resident_turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    ("g1", "cid-guard-1", "b1", "s1", "f1", now_ms - 1000, "reply", "reply_delivered", "你好", "欢迎。", None),
                    ("g2", "cid-guard-2", "b2", "s1", "f2", now_ms - 500, None, "backend_unavailable", None, None, None),
                ],
            )
            conn.commit()
            conn.close()

            turns = liveops_audit.build_report(
                log_path=None, turns_db=db_path, roster_path=roster_path, canon_path=None, since_hours=24
            )["residentTurns"]
            by_cid = {item["characterId"]: item for item in turns["topResidents"]}
            self.assertEqual(len(by_cid), 2)
            self.assertEqual(by_cid["cid-guard-1"]["delivered"], 1)
            self.assertEqual(by_cid["cid-guard-2"]["failed"], 1)

    def test_since_hours_includes_rotated_archives_and_splits_current_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = "\n".join(
                [
                    "[08:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?",
                ]
            )
            archive_hit = "\n".join(
                [
                    "[18:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?",
                    "[18:00:01] [Server thread/ERROR]: Nag author(s): 'Lumine' of 'MythicMobs v5.9.5' about the following: This plugin is not properly shutting down its async tasks when it is being shut down.",
                    "[18:00:02] [RCON Client /10.1.2.3 #5/ERROR]: Thread RCON Client /10.1.2.3 #5 failed main thread check: Command Dispatched Async: minecraft:save-all",
                    "[18:00:03] [vortex-file-io/WARN] [VortexRPG]: Revision conflict while saving 00000000-0000-4000-8000-000000000099 (disk=1, expected=0)",
                    "[18:00:04] [vortex-file-io/WARN] [VortexRPG]: Native profile save not confirmed: CompletionException",
                    "[18:00:05] [Server thread/WARN] [NumenPathing]: [numen-path] Kirito#abc123 主线程这一刻寻路用了 12.5ms(阈值 5.0ms)",
                    "[18:00:06] [Server thread/INFO] [folkways-labor]: pathfinding denied farEnd from=1,2,3 goal=4,5,6 goals=1",
                ]
            )
            early_restart = "[03:10:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?\n"
            current = "\n".join(
                [
                    "[11:00:00] [Server thread/ERROR]: [AgentFriend] boom",
                    "[11:05:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?",
                ]
            )
            with gzip.open(root / "2027-01-01-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write(outside + "\n")
            with gzip.open(root / "2027-01-01-2.log.gz", "wt", encoding="utf-8") as handle:
                handle.write(archive_hit + "\n")
            with gzip.open(root / "2026-12-30-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[22:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?\n")
            with gzip.open(root / "2026-12-31-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[23:50:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?\n")
            with zipfile.ZipFile(root / "2027-01-02-1.log.zip", "w") as archive:
                archive.writestr("2027-01-02-1.log", early_restart)
            with zipfile.ZipFile(root / "debug-1.log.zip", "w") as archive:
                archive.writestr("debug.log", "[11:30:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?\n")
            latest = root / "latest.log"
            latest.write_text(current + "\n", encoding="utf-8")
            bench = datetime(2027, 1, 2, 12, 0, 0)
            _pin_mtime(latest, bench)
            canon = root / "world-canon.json"
            canon.write_text(
                json.dumps(
                    {
                        "worldName": "千灯纪",
                        "coreTruths": ["青穗里已移除", "黑旗营地仍在", "首领是伊尔芬格", "六大职业可选"],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            report = liveops_audit.build_report(
                log_path=latest,
                turns_db=None,
                roster_path=None,
                canon_path=canon,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            server_log = report["serverLog"]
            self.assertEqual(server_log["scope"], "window")
            self.assertEqual(server_log["cantKeepUpCount"], 3)
            self.assertEqual(server_log["kiritoPathingWarns"], 1)
            self.assertEqual(server_log["pathfindingDenied"], 1)
            self.assertTrue(server_log["shutdownSave"]["detected"])
            self.assertEqual(server_log["shutdownSave"]["vortexRevisionConflicts"], 1)
            self.assertEqual(server_log["shutdownSave"]["rconAsyncDispatchFailures"], 1)
            self.assertEqual(server_log["shutdownSave"]["mythicMobsShutdownFailures"], 1)
            self.assertEqual(server_log["currentLog"]["cantKeepUpCount"], 1)
            self.assertEqual(server_log["currentLog"]["levels"]["ERROR"], 1)
            self.assertEqual(server_log["currentLog"]["kiritoPathingWarns"], 0)
            self.assertEqual(server_log["windowLog"]["cantKeepUpCount"], 3)
            scanned = set(server_log["filesScanned"])
            self.assertIn("2027-01-01-2.log.gz", scanned)
            self.assertIn("2027-01-02-1.log.zip", scanned)
            self.assertIn("latest.log", scanned)
            self.assertNotIn("debug-1.log.zip", scanned)
            self.assertNotIn("2026-12-30-1.log.gz", scanned)
            self.assertNotIn("2026-12-31-1.log.gz", scanned)
            blob = json.dumps(server_log, ensure_ascii=False)
            self.assertEqual(server_log["levels"]["ERROR"], 3)
            self.assertIn("<ip>", blob)
            self.assertNotIn("10.1.2.3", blob)
            self.assertNotIn("00000000-0000-4000-8000-000000000099", blob)
            self.assertNotIn("_errorCounts", blob)
            self.assertNotIn("_warnCounts", blob)
            self.assertEqual(report["worldCanon"]["status"], "OK")
            md = liveops_audit.render_markdown(report)
            self.assertIn("全窗口（含旋转日志）", md)
            self.assertIn("当前 `latest.log`", md)
            self.assertIn("关服存盘冲突：`CONFLICT`", md)
            self.assertIn("核对状态：`OK`", md)

    def test_single_family_save_conflict_triggers_conflict(self):
        cases = [
            (
                "vortex-revision",
                "[12:00:00] [vortex-file-io/WARN] [VortexRPG]: Revision conflict while saving profile (disk=1, expected=0)\n",
                True,
            ),
            (
                "vortex-unconfirmed",
                "[12:00:00] [vortex-file-io/WARN] [VortexRPG]: Native profile save not confirmed: CompletionException\n",
                True,
            ),
            (
                "rcon-only",
                "[12:00:00] [RCON Client/ERROR]: Thread RCON Client failed main thread check: Command Dispatched Async: minecraft:save-all\n",
                True,
            ),
            (
                "mythic-only",
                "[12:00:00] [Server thread/INFO]: [MythicMobs] This plugin is not properly shutting down its async tasks when it is being shut down.\n",
                False,
            ),
        ]
        for name, line, expect_conflict in cases:
            with self.subTest(name=name):
                with tempfile.TemporaryDirectory() as tmp:
                    latest = Path(tmp) / "latest.log"
                    latest.write_text(line, encoding="utf-8")
                    report = liveops_audit.build_report(
                        log_path=latest,
                        turns_db=None,
                        roster_path=None,
                        canon_path=None,
                        since_hours=None,
                    )
                    shutdown = report["serverLog"]["shutdownSave"]
                    self.assertEqual(shutdown["detected"], expect_conflict)
                    md = liveops_audit.render_markdown(report)
                    if expect_conflict:
                        self.assertIn("关服存盘冲突：`CONFLICT`", md)
                        self.assertEqual(report["status"], "ATTENTION")
                    else:
                        self.assertIn("关服存盘冲突：`CLEAR`", md)
                        self.assertTrue(shutdown["mythicObserved"])
                        self.assertGreater(shutdown["mythicMobsShutdownFailures"], 0)
                        self.assertEqual(report["status"], "ATTENTION")
                        self.assertIn("MythicMobs 关服失败单独观察", md)

    def test_bad_archives_and_clocks_do_not_crash(self):
        self.assertIsNone(liveops_audit._clock_seconds("[99:99:99] [Server thread/ERROR]: bad clock"))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with gzip.open(root / "2027-01-02-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[12:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded?\n")
            with zipfile.ZipFile(root / "2027-01-02-2.log.zip", "w"):
                pass
            bad = root / "2027-01-02-3.log.zip"
            with zipfile.ZipFile(bad, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                archive.writestr("2027-01-02-3.log", "[12:00:01] [Server thread/ERROR]: should-not-count\n" * 20)
            blob = bytearray(bad.read_bytes())
            sig = blob.find(b"PK\x03\x04")
            name_len = int.from_bytes(blob[sig + 26 : sig + 28], "little")
            extra_len = int.from_bytes(blob[sig + 28 : sig + 30], "little")
            data_start = sig + 30 + name_len + extra_len
            comp_size = int.from_bytes(blob[sig + 18 : sig + 22], "little")
            for offset in range(data_start, data_start + comp_size):
                blob[offset] = 0
            bad.write_bytes(blob)
            with gzip.open(root / "2027-99-99-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[12:00:00] [Server thread/ERROR]: illegal-date\n")
            latest = root / "latest.log"
            latest.write_text(
                "[99:99:99] [Server thread/ERROR]: bad-clock\n[12:00:02] [Server thread/ERROR]: counted\n",
                encoding="utf-8",
            )
            bench = datetime(2027, 1, 2, 18, 0, 0)
            _pin_mtime(latest, bench)
            report = liveops_audit.build_report(
                log_path=latest,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            server_log = report["serverLog"]
            self.assertNotIn("2027-99-99-1.log.gz", server_log["filesScanned"])
            self.assertIn("2027-01-02-3.log.zip", server_log["unreadableFiles"])
            self.assertIn("2027-01-02-2.log.zip", server_log["filesScanned"])
            self.assertGreaterEqual(server_log["levels"].get("ERROR", 0), 1)
            self.assertNotIn("illegal-date", json.dumps(server_log))
            self.assertNotIn("should-not-count", json.dumps(server_log))

    def test_merged_top_errors_keep_cross_file_counts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def body(prefix: str) -> str:
                rows = []
                for letter in "ABCDEFGHIJ":
                    rows.extend(
                        f"[12:00:00] [Server thread/ERROR]: [{prefix}{letter}] noise" for _ in range(5)
                    )
                rows.extend("[12:00:00] [Server thread/ERROR]: [Target] hidden_sig" for _ in range(4))
                return "\n".join(rows) + "\n"

            with gzip.open(root / "2027-01-02-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write(body("Alpha"))
            with gzip.open(root / "2027-01-02-2.log.gz", "wt", encoding="utf-8") as handle:
                handle.write(body("Beta"))
            latest = root / "latest.log"
            latest.write_text("[12:00:01] [Server thread/INFO]: quiet\n", encoding="utf-8")
            bench = datetime(2027, 1, 2, 18, 0, 0)
            _pin_mtime(latest, bench)
            report = liveops_audit.build_report(
                log_path=latest,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            top = report["serverLog"]["topErrors"]
            self.assertEqual(len(top), 10)
            self.assertEqual(top[0]["count"], 8)
            self.assertIn("hidden_sig", top[0]["signature"])
            blob = json.dumps(report["serverLog"])
            self.assertNotIn("_errorCounts", blob)

    def test_archive_sequence_sort_and_unread_current_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with gzip.open(root / "2027-01-01-10.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[23:00:00] [Server thread/ERROR]: later-archive\n")
            with gzip.open(root / "2027-01-01-2.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[11:00:00] [Server thread/ERROR]: earlier-archive\n")
            latest = root / "latest.log"
            latest.write_text("", encoding="utf-8")
            bench = datetime(2027, 1, 2, 8, 0, 0)
            _pin_mtime(latest, bench)
            report = liveops_audit.build_report(
                log_path=latest,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            server_log = report["serverLog"]
            self.assertEqual(
                server_log["filesScanned"][:2],
                ["2027-01-01-2.log.gz", "2027-01-01-10.log.gz"],
            )
            self.assertEqual(server_log["firstTimestamp"], "11:00:00")
            self.assertEqual(server_log["lastTimestamp"], "23:00:00")
            self.assertIn("11:00:00", server_log["earliestLineAt"])
            self.assertIn("23:00:00", server_log["latestLineAt"])

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            missing_current = root / "latest.log"
            missing_current.mkdir()
            bench = datetime(2027, 1, 2, 12, 0, 0)
            _pin_mtime(missing_current, bench)
            with gzip.open(root / "2027-01-02-1.log.gz", "wt", encoding="utf-8") as handle:
                handle.write("[11:00:00] [Server thread/ERROR]: archive-only\n")
            report = liveops_audit.build_report(
                log_path=missing_current,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            md = liveops_audit.render_markdown(report)
            header = md.index("### 当前 `latest.log`")
            section = md[header : header + 80]
            self.assertIn("未读到当前日志", section)
            self.assertNotIn("行数", section)
            self.assertNotIn("关服存盘冲突：`CLEAR`", section)

    def test_stale_latest_log_and_window_grace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stale = root / "latest.log"
            stale.write_text("[10:00:00] [Server thread/ERROR]: stale-line\n", encoding="utf-8")
            old = datetime(2027, 1, 1, 10, 0, 0).timestamp()
            os.utime(stale, (old, old))
            report = liveops_audit.build_report(
                log_path=stale,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=datetime(2027, 1, 3, 12, 0, 0),
                log_dir=root,
            )
            self.assertEqual(report["serverLog"]["levels"].get("ERROR", 0), 0)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            latest = root / "latest.log"
            latest.write_text("[12:00:30] [Server thread/ERROR]: just-after\n", encoding="utf-8")
            bench = datetime(2027, 1, 2, 12, 0, 0)
            _pin_mtime(latest, bench)
            report = liveops_audit.build_report(
                log_path=latest,
                turns_db=None,
                roster_path=None,
                canon_path=None,
                since_hours=24,
                now=bench,
                log_dir=root,
            )
            self.assertEqual(report["serverLog"]["levels"].get("ERROR", 0), 1)

        missing = liveops_audit.analyze_server_log(Path(tempfile.gettempdir()) / "missing-liveops" / "latest.log")
        self.assertFalse(missing["present"])
        self.assertEqual(missing["path"], "latest.log")
        self.assertNotIn("\\", missing["path"])
        self.assertNotIn("/", missing["path"])

    def test_world_canon_incomplete_when_anchor_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            canon = Path(tmp) / "world-canon.json"
            canon.write_text(json.dumps({"worldName": "千灯纪", "coreTruths": ["只有一句"]}), encoding="utf-8")
            report = liveops_audit.analyze_world_canon(canon)
            self.assertEqual(report["status"], "INCOMPLETE")
            self.assertIn("黑旗", report["missingAnchors"])

    def test_public_resident_docs_omit_private_ids_and_keep_voice_fixes(self):
        docs = REPO_ROOT / "paper/integrations/resident-registry/resident-docs"
        canon = (docs / "world-canon.json").read_text(encoding="utf-8")
        dossiers = json.loads((docs / "dossiers.json").read_text(encoding="utf-8"))
        blob = canon + json.dumps(dossiers, ensure_ascii=False)
        self.assertIsNone(re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", blob, re.I))
        self.assertIsNone(re.search(r"[A-Za-z]:\\", blob))
        self.assertNotIn("-1625, 86, -2552", blob)
        self.assertIn("-1645, 65, -2547", canon)
        self.assertIn("/mycli guild travel illager_camp", canon)
        residents = dossiers["residents"]
        self.assertEqual(len(residents), 37)
        self.assertIn("arena start recommended", json.dumps(residents["trial-platform-manager"], ensure_ascii=False))
        self.assertIn("背包和装备保留", json.dumps(residents["trial-platform-manager"], ensure_ascii=False))
        self.assertIn("不负责工坊运转", json.dumps(residents["storyteller"], ensure_ascii=False))
        self.assertNotIn("逛逛工坊", json.dumps(residents["storyteller"], ensure_ascii=False))
        peddler = json.dumps(residents["village_travel_peddler"], ensure_ascii=False)
        self.assertIn("/mycli trade shop list", peddler)
        self.assertIn("绿宝石", peddler)
        self.assertIn("不要复读「只认金币或指定物资」", peddler)
        guide = json.dumps(residents["spawn-quest-guide"], ensure_ascii=False)
        self.assertIn("-1686,66,-2552", guide)
        self.assertIn("/mycli goto oasis", guide)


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

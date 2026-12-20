import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from agent_mc_harness.models import ActionReceipt, BodyAction, BodySnapshot
from minecraft_skills import bounded_goto_code, compile_step, goto_arrived, goto_check_room, resolve_goto
from tracked_travel import invalid_destination, project_travel, read_travel, server_request_id, skipped_travel, tracked_command


def evidence(action, tag, *rows):
    text = "ok · 1 call\nstdout:\n" + "\n".join(f"{tag} {json.dumps(row)}" for row in rows)
    return ActionReceipt(request_id=action.request_id, verb=action.verb, status="completed", terminal=True, text=text)


class NearTravelTest(unittest.IsolatedAsyncioTestCase):
    def test_near_radius_and_dimension(self):
        step = {"skill": "goto", "at": ["~4", 80, 0], "walkOnly": True, "radius": 2}
        target = resolve_goto(compile_step(step, "walk_test"), {"x": -0.2, "y": 80, "z": 0})
        self.assertEqual(target.args["x"], 3)
        self.assertIn("move.walk_only(dest, 2)", bounded_goto_code(target.args))
        self.assertTrue(goto_arrived(target, BodySnapshot(dimension="minecraft:overworld",
                                                        position={"x": 1.8, "y": 80, "z": 0}), "minecraft:overworld"))
        self.assertFalse(goto_arrived(target, BodySnapshot(dimension="minecraft:overworld",
                                                         position={"x": 1.8, "y": 81, "z": 0}), "minecraft:overworld"))
        self.assertFalse(goto_arrived(target, BodySnapshot(dimension="minecraft:the_nether",
                                                         position={"x": 3, "y": 80, "z": 0}), "minecraft:overworld"))

    def test_bounded_primitive_rejects_unvalidated_fields(self):
        with self.assertRaisesRegex(ValueError, "coordinates"):
            bounded_goto_code({"x": "3", "y": 80, "z": 0, "walkOnly": True})
        for value in (True, 0, 5, 2.5):
            with self.subTest(radius=value), self.assertRaisesRegex(ValueError, "radius"):
                compile_step({"skill": "goto", "at": [1, 80, 0], "radius": value}, "walk_test")

    def test_room_projection_rejects_adjacent_floors_and_stale_runs(self):
        room = {"site": "aincrad_01", "runId": "04631cde-dd31-40c6-b914-7258d3080189", "stage": 2}
        action = compile_step({"skill": "goto", "at": [3, 80, 0], "dimension": "aincrad",
                               "walkOnly": True, "radius": 2, "room": room}, "walk_test")
        base = {"schemaVersion": 1, "id": room["site"], "run": room["runId"], "stage": room["stage"],
                "participant": True, "active": True, "paused": False, "phase": "moving", "insideCombatArea": True}
        each = lambda row: evidence(action, "MC_SITE_DUNGEON_STATE", row)
        self.assertTrue(goto_check_room(each(base), room, True))
        self.assertFalse(goto_check_room(each({**base, "insideCombatArea": False}), room, True))
        self.assertFalse(goto_check_room(each({**base, "stage": 3}), room, True))
        self.assertFalse(goto_check_room(each({**base, "run": "a-different-run"}), room))

    async def test_travel_read_uses_no_write_and_rejects_foreign_receipt(self):
        original = BodyAction(verb="command", request_id="cd_travel", args={"line": "/mycli goto guild"})
        submitted = tracked_command("qa-body", original)
        original_server_id = server_request_id("qa-body", original)
        self.assertIn(f"--request-id {original_server_id}", submitted.args["line"])
        self.assertNotEqual(original_server_id, server_request_id("other-body", original))
        base = {"schemaVersion": 1, "requestId": original_server_id, "target": "guild",
                "status": "pending", "reason": "loading", "terminal": False}
        late_foreign = {**base, "requestId": "foreign", "status": "denied", "terminal": True}
        result = project_travel("qa-body", original, evidence(submitted, "MC_TRAVEL_REQUEST", base, late_foreign))
        self.assertEqual((result.request_id, result.status), (original.request_id, "accepted"))
        self.assertEqual(result.data["next_safe_args"], {"requestId": original.request_id})
        self.assertIn('numen_result {"requestId":"cd_travel"}', result.text)

        class Body:
            async def act(_, query):
                self.assertEqual(query.args["line"], f"/mycli goto result {original_server_id} --json")
                return evidence(query, "MC_TRAVEL_REQUEST", {**base, "status": "arrived", "terminal": True,
                                "reason": "ok", "arrival": {"dimension": "minecraft:overworld", "x": 3, "y": 80, "z": 0}})
        later = await read_travel(Body(), "qa-body", original)
        self.assertEqual((later.request_id, later.status, later.terminal), (original.request_id, "completed", True))

    def test_denial_advice_is_scoped_and_never_uses_a_server_suggested_write(self):
        for target, reason, command in (
            ("personal:list", "unsafe_landing", "/mycli waypoint list"),
            ("shared:help", "share_unavailable", "/mycli waypoint shared"),
            ("landmark:overworld", "not_found", "/mycli landmark list"),
            ("arena", "unknown_destination", "/mycli waypoint"),
            ("guild", "in_activity", "/mycli status"),
            ("guild", "protected_exit", "/mycli land here"),
            ("personal:camp", "not_enough_mana", "/mycli status"),
        ):
            with self.subTest(target=target, reason=reason):
                action = BodyAction(verb="command", request_id="original_trip", args={"line": f"/mycli goto {target}"})
                self.assertIsNone(invalid_destination(action, target))
                server_id = server_request_id("qa-body", action)
                row = dict(schemaVersion=1, requestId=server_id, target=target, status="denied", reason=reason,
                           terminal=True, spentMana=0, nextCommand="/mycli goto village")
                submitted = tracked_command("qa-body", action)
                result = project_travel("qa-body", action, evidence(submitted, "MC_TRAVEL_REQUEST", row))
                self.assertEqual(result.status, "rejected")
                self.assertEqual(result.data["receipt"], row)
                self.assertEqual(result.data["next_safe_command"], command)
                duplicate = action.model_copy(update={"request_id": "new_trip"})
                gate = skipped_travel(duplicate, action.request_id, result, None)
                self.assertEqual(gate.data["nextCommand"], command)
                self.assertEqual(gate.data["previousReceipt"], row)
                self.assertNotIn("/mycli goto", result.text + gate.text)

    async def test_original_goal_matches_server_normalization_without_changing_its_id(self):
        body = "qa-body"
        for old_target, server_target in (("ＡＲＥＮＡ", "arena"), ("⼯会", "guild"), ("公会", "guild"), ("试炼场", "arena")):
            with self.subTest(old_target=old_target):
                action = BodyAction(verb="command", request_id="original_waypoint", args={"line": f"/mycli goto {old_target}"})
                original_id = server_request_id(body, action)

                class Body:
                    async def act(_, query):
                        self.assertEqual(query.args["line"], f"/mycli goto result {original_id} --json")
                        return evidence(query, "MC_TRAVEL_REQUEST", {"schemaVersion": 1, "requestId": original_id, "target": server_target,
                                        "status": "arrived", "terminal": True, "reason": "ok",
                                        "arrival": {"dimension": "minecraft:overworld", "x": 3, "y": 80, "z": 0}})

                self.assertEqual(tracked_command(body, action).request_id, action.request_id)
                result = await read_travel(Body(), body, action)
                self.assertEqual((result.request_id, result.status, result.terminal), (action.request_id, "completed", True))


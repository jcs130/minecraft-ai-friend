import copy
import json
from pathlib import Path
import unittest
from uuid import UUID

from prepare_roster import build_configs, canonical_uuid, unique_keys


SOURCE = Path(__file__).with_name("resident-cohort.json")
WORLD = "minecraft:overworld"
COLONY = "2da91e79-1255-4cfc-bf7c-887a4dcecf7f"
OLD_BODY = "a7aeccd9-ba71-4db1-8c5b-e4abca89d441"


class RosterTest(unittest.TestCase):
    def setUp(self):
        self.design = json.loads(SOURCE.read_text(encoding="utf-8"))
        self.receipt = {
            "world": WORLD,
            "colonyId": COLONY,
            "residents": [
                {"roleId": resident["roleId"], "bodyUuid": str(UUID(int=100 + i)), "name": resident["name"]}
                for i, resident in enumerate(self.design["residents"])
            ],
        }
        self.voice = {
            "schema": 1,
            "roles": [{"id": OLD_BODY, "name": "原居民", "residentId": "old", "voice": "old-voice", "kind": "villager"}],
        }
        self.harness = {"port": 29653, "profiles": [{"bodyUuid": OLD_BODY, "residentId": "old"}]}
        self.token = Path.cwd() / "isolated.key"

    def prepare(self, *, world=WORLD, colony=COLONY):
        return build_configs(
            self.design, self.receipt, self.voice, self.harness,
            expected_world=world, expected_colony=colony, decide_token_file=self.token,
        )

    def test_append_preserves_existing_rows_and_binds_one_cohort(self):
        before = copy.deepcopy((self.voice, self.harness))
        configs = self.prepare()
        self.assertEqual((self.voice, self.harness), before)
        self.assertEqual(configs["npc-voices.json"]["roles"][0], self.voice["roles"][0])
        profiles = configs["villager-harness.json"]["profiles"]
        dialogue = configs["folkways-dialogue.json"]
        self.assertEqual(len(profiles), 13)
        self.assertEqual(len(dialogue["residents"]), 12)
        self.assertEqual(dialogue["decideEndpoint"], "http://127.0.0.1:29653/v1/villager/decide")
        self.assertEqual(dialogue["decideTokenFile"], str(self.token))
        self.assertEqual(profiles[0], self.harness["profiles"][0])
        for expected, profile, binding in zip(self.design["residents"], profiles[1:], dialogue["residents"], strict=True):
            self.assertEqual(profile["characterId"], expected["characterId"])
            self.assertNotEqual(profile["characterId"], profile["bodyUuid"])
            self.assertEqual(profile["bodyUuid"], binding["bodyUuid"])
            self.assertEqual(binding["colonyUuid"], COLONY)

    def test_accepted_new_body_preserves_character_identity(self):
        before = self.prepare()["villager-harness.json"]["profiles"][1]
        self.receipt["residents"][0]["bodyUuid"] = str(UUID(int=1984))
        after = self.prepare()["villager-harness.json"]["profiles"][1]
        self.assertNotEqual(before["bodyUuid"], after["bodyUuid"])
        self.assertEqual(before["characterId"], after["characterId"])
        self.assertEqual(before["residentId"], after["residentId"])

    def test_rejects_wrong_world_or_colony(self):
        for params in ({"world": "minecraft:the_end"}, {"colony": OLD_BODY}):
            with self.subTest(params=params), self.assertRaisesRegex(ValueError, "different"):
                self.prepare(**params)

    def test_rejects_incomplete_or_duplicate_native_binding(self):
        row = self.receipt["residents"].pop()
        with self.assertRaisesRegex(ValueError, "do not match"):
            self.prepare()
        self.receipt["residents"].append(row)
        row["bodyUuid"] = self.receipt["residents"][0]["bodyUuid"]
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.prepare()

    def test_does_not_attach_new_resident_to_existing_body(self):
        self.receipt["residents"][0]["bodyUuid"] = OLD_BODY
        with self.assertRaisesRegex(ValueError, "identity is already in use"):
            self.prepare()

    def test_alias_collision_detects_unicode_normalization(self):
        self.voice["roles"][0]["spokenAliases"] = ["ＡｂＣ"]
        self.design["residents"][0]["aliases"] = ["abc"]
        with self.assertRaisesRegex(ValueError, "alias is already in use"):
            self.prepare()

    def test_rejects_voice_profile_under_a_different_visible_name(self):
        self.receipt["residents"][0]["name"] = "另一个人"
        with self.assertRaisesRegex(ValueError, "native resident name"):
            self.prepare()

    def test_rejects_different_harness_token_file(self):
        self.harness["tokenFile"] = str(self.token.with_name("other-isolated.key"))
        with self.assertRaisesRegex(ValueError, "differs"):
            self.prepare()

    def test_rejects_duplicate_json_keys_and_nil_uuid(self):
        with self.assertRaisesRegex(ValueError, "duplicate JSON key"):
            json.loads('{"id":1,"id":2}', object_pairs_hook=unique_keys)
        with self.assertRaisesRegex(ValueError, "non-nil"):
            canonical_uuid(str(UUID(int=0)), "body")


if __name__ == "__main__":
    unittest.main()

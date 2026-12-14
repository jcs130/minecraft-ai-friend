"""qd_life route visibility and offline merge invariants. No server connection."""
from copy import deepcopy
import unittest

import yaml

from stage_ruins import ACTIONS, MENTOR, SECTIONS, TEMPLATE, UniqueLoader, merge, section


TEMPLATE_BYTES = TEMPLATE.read_bytes()
PACKAGE = yaml.load(TEMPLATE_BYTES, Loader=UniqueLoader)


def legacy():
    data = deepcopy(PACKAGE)
    for path in SECTIONS:
        node = section(data, path)
        for key in list(node):
            if key.startswith("ruin_"):
                del node[key]
    welcome = section(data, MENTOR + ("NPC_options", "welcome"))
    welcome["pointers"] = welcome["pointers"].replace("ruin_story,", "")
    data["npcs"]["mentor"] = "FancyNpcs 9c611f9a-8ab7-464a-999d-c954fe9bc0df"
    data["actions"]["independent"] = "tag add previous"
    return ("# keep this comment\n" + yaml.safe_dump(data, sort_keys=False, allow_unicode=True,
                                                     width=1024)).replace("\n", "\r\n").encode("utf8")


class RuinStoryDataTest(unittest.TestCase):
    def test_additive_and_idempotent(self):
        original = legacy()
        after = merge(original, TEMPLATE_BYTES)
        self.assertEqual(merge(after, TEMPLATE_BYTES), after)
        self.assertEqual(merge(TEMPLATE_BYTES, TEMPLATE_BYTES), TEMPLATE_BYTES)
        self.assertIn(b"# keep this comment\r\n", after)
        self.assertNotIn(b"\n", after.replace(b"\r\n", b""))
        parsed = yaml.load(after, Loader=UniqueLoader)
        self.assertEqual(parsed["npcs"], yaml.safe_load(original)["npcs"])
        self.assertEqual(parsed["actions"]["independent"], "tag add previous")
        self.assertTrue(ACTIONS.items() <= parsed["actions"].items())

    def test_reject_ambiguous_or_changed_target(self):
        for source in [
            legacy().replace(b"actions:", b"actions:\r\n  ruin_seal: tag add unrelated"),
            legacy().replace(b"3.2.0-QUEST-2", b"2.0"),
            legacy().replace(b"actions:", b"actions: {}\r\nactions:"),
            legacy().replace(b"NPC_options:", b"NPC_options: # unexpected layout"),
        ]:
            with self.assertRaises(ValueError):
                merge(source, TEMPLATE_BYTES)

    def test_no_rewards_or_side_effects_in_dialogue(self):
        mentor = section(PACKAGE, MENTOR)
        for side, other in [("NPC_options", "player_options"), ("player_options", "NPC_options")]:
            for key, option in mentor[side].items():
                if not key.startswith("ruin_"):
                    continue
                self.assertTrue(option.keys() <= {"text", "pointers", "conditions"})
                for pointer in option["pointers"].split(","):
                    self.assertIn(pointer, mentor[other])
        for key, action in ACTIONS.items():
            self.assertEqual(PACKAGE["actions"][key], action)
        self.assertIn("ruin_story", mentor["NPC_options"]["welcome"]["pointers"].split(","))

    def test_endings_are_independent_and_replayable(self):
        mentor = section(PACKAGE, MENTOR)
        buttons = mentor["player_options"]
        intro = mentor["NPC_options"]["ruin_intro"]
        self.assertIn("4张普通纸", intro["text"])
        for seen in [set(), {"escort"}, {"seal"}, {"escort", "seal"}]:
            tags = {"ruin_" + name for name in seen}
            visible = set()
            for button in intro["pointers"].split(","):
                item = buttons[button]
                if "conditions" not in item or item["conditions"] in tags:
                    visible.add(button)
            self.assertEqual(visible, {"ruin_paper", "back", "bye"} | {k + "_story" for k in tags})
            for name in tags:
                self.assertEqual(PACKAGE["conditions"][name], "tag " + name)
                ending = mentor["NPC_options"][buttons[name + "_story"]["pointers"]]
                self.assertEqual(ending["conditions"], name)
                self.assertIn("4张普通纸", ending["text"])
                self.assertIn("另查当次进度", ending["text"])
        details = mentor["NPC_options"]["ruin_paper_info"]["text"]
        self.assertIn("主背包非快捷栏", details)
        self.assertIn("手动存入公共箱不算", details)


if __name__ == "__main__":
    unittest.main()

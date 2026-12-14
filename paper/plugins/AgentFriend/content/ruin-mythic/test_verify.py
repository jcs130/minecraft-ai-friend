import unittest

from verify import MOBS, ROOT, SKILLS, inspect_pack

MOB_TEXT = (ROOT / MOBS).read_text(encoding="utf8")
SKILL_TEXT = (ROOT / SKILLS).read_text(encoding="utf8")


class RuinPackTests(unittest.TestCase):
    def test_ten_native_stances(self):
        self.assertEqual(10, len(inspect_pack(MOB_TEXT, SKILL_TEXT)))

    def test_boss_definition_frozen(self):
        for old, new in [
            ("Type: VINDICATOR", "Type: ZOMBIE"),
            ("PreventOtherDrops: true", "PreventOtherDrops: false"),
            ("Health: 108", "Health: 200"),
            ("@self", "@PlayersInRadius{r=5}"),
        ]:
            with self.subTest(old=old), self.assertRaises(ValueError):
                inspect_pack(MOB_TEXT.replace(old, new, 1), SKILL_TEXT)

    def test_reject_mechanics_outside_stances(self):
        for old, new in [
            ("@self", "@target"),
            ("SPEED", "POISON"),
            ("potion{", "summon{"),
            ("  - delay 26", "  - command{c=test} @self"),
            ("duration=32", "duration=999"),
            ("  - delay 26", "  - delay 2"),
            ("  Cooldown: 7", "  Cooldown: 0"),
        ]:
            with self.subTest(new=new), self.assertRaises(ValueError):
                inspect_pack(MOB_TEXT, SKILL_TEXT.replace(old, new, 1))

    def test_reject_duplicate_yaml(self):
        with self.assertRaisesRegex(ValueError, "duplicate YAML key"):
            inspect_pack(MOB_TEXT, SKILL_TEXT + "\nQD_Ruins_BoardingRush: {}\n")

    def test_reject_undifferentiated_mob_mechanics(self):
        # Different sounds and timers do not count as different tactics.
        copy = (SKILL_TEXT.replace("SPEED;duration=44;level=0", "SPEED;duration=32;level=1")
                .replace("SLOWNESS;duration=22;level=3", "SLOWNESS;duration=30;level=1"))
        with self.assertRaisesRegex(ValueError, "boss effects must differ"):
            inspect_pack(MOB_TEXT, copy)


if __name__ == "__main__":
    unittest.main()

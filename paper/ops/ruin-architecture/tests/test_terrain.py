"""Small synthetic worlds cover record packing, refusal and preservation rules without a game install."""

import json
import math
import sqlite3
import sys
import unittest
import zlib
from pathlib import Path
from tempfile import TemporaryDirectory

import nbtlib as nbt
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from forge.anvil import (
    Column,
    Snapshot,
    digest,
    extract,
    nbt_bytes,
    pack,
    region_key,
    section_grid,
    slot,
    unpack,
)
from forge.guard import filter_scene, fixture
from forge.landings import TERMINALS, boards
from forge.model import Blocks, Scene
from forge.stage import encode_state, patch_chunk, verify_chunk, write_terrain
from forge.walk import Walk
from prepare import prepare, safety


def tile(block):
    return block, ()


def section(y, full):
    return nbt.Compound(
        {
            "Y": nbt.Byte(y),
            "block_states": nbt.Compound(
                {
                    "palette": nbt.List[nbt.Compound](
                        [encode_state(tile("stone" if full else "air"))]
                    )
                }
            ),
            "biomes": nbt.Compound(
                {"palette": nbt.List[nbt.String]([nbt.String("minecraft:plains")])}
            ),
            "SkyLight": nbt.ByteArray(np.zeros(2048, dtype=np.int8)),
            "survey": nbt.String("retain"),
        }
    )


def chunk(x, z):
    return nbt.File(
        {
            "DataVersion": nbt.Int(3955),
            "isLightOn": nbt.Byte(1),
            "Status": nbt.String("minecraft:full"),
            "xPos": nbt.Int(x),
            "yPos": nbt.Int(-4),
            "zPos": nbt.Int(z),
            "sections": nbt.List[nbt.Compound](
                [section(y, y < 4) for y in range(-4, 20)]
            ),
            "block_entities": nbt.List[nbt.Compound]([]),
            "fluid_ticks": nbt.List[nbt.Compound]([]),
            "block_ticks": nbt.List[nbt.Compound]([]),
            "Heightmaps": nbt.Compound(
                {
                    key: pack([128] * 256, 9)
                    for key in (
                        "OCEAN_FLOOR",
                        "MOTION_BLOCKING",
                        "MOTION_BLOCKING_NO_LEAVES",
                        "WORLD_SURFACE",
                    )
                }
            ),
            "workshop": nbt.String("not a terrain key"),
        }
    )


def record(data):
    payload = zlib.compress(nbt_bytes(data))
    content = (len(payload) + 1).to_bytes(4, "big") + b"\x02" + payload
    return content.ljust(4096 * math.ceil(len(content) / 4096), b"\0")


def area(data):
    x, z = int(data["xPos"]), int(data["zPos"])
    h = bytearray(8192)
    r = record(data)
    k = slot(x, z)
    h[k : k + 4] = (512 + len(r) // 4096).to_bytes(4, "big")
    h[k + 4096 : k + 4100] = b"time"
    return h + r


def snapshot(root):
    for path in (
        "world/region",
        "world/entities",
        "plugins/AgentFriend",
        "plugins/WorldGuard/worlds/world",
        "plugins/CoreProtect",
    ):
        (root / path).mkdir(parents=True)
    (root / "plugins/AgentFriend/dungeons.yml").write_text(
        '{"schema-version":1,"sites":{"abc":{"rooms":[{"center":[-24,64,-8]}],"entry":[-24,64,-8],"world":"world"}}}',
        encoding="utf8",
    )
    (root / "plugins/WorldGuard/worlds/world/regions.yml").write_text(
        "regions: {}", encoding="utf8"
    )
    db = root / "plugins/CoreProtect/database.db"
    c = sqlite3.connect(db)
    try:
        c.executescript("""CREATE TABLE co_world(world);INSERT INTO co_world VALUES('world');
            CREATE TABLE co_block(wid,x,y,z,action);INSERT INTO co_block VALUES (1,-23,64,-8,1);""")
        c.commit()
    finally:
        c.close()
    (root / "world/region/r.-1.-1.mca").write_bytes(area(chunk(-2, -1)))
    return Snapshot(root)


class Terrain(unittest.TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.parent = Path(d.name)
        self.root = self.parent / "snap"
        self.s = snapshot(self.root)
        self.m = Blocks.__new__(Blocks)
        self.m.data = {
            key: {
                "full": key not in ("air", "water", "stone_button"),
                "collides": key not in ("air", "water", "stone_button"),
                "values": {},
                "defaults": {},
            }
            for key in (
                "air",
                "water",
                "stone",
                "quartz_block",
                "cobblestone",
                "sand",
                "stone_button",
                "chest",
                "oak_sign",
                "barrier",
            )
        }
        self.a = Scene(self.s, self.m, "abc")
        self.orig = self.root / "world/region/r.-1.-1.mca"

    def test_nonaligned_long_roundtrips(self):
        for bits in range(4, 13):
            data = np.random.default_rng(321).integers(0, 1 << bits, size=4096)
            words = pack(data, bits)
            self.assertEqual(len(words), math.ceil(len(data) / (64 // bits)))
            np.testing.assert_array_equal(unpack(words, len(data), bits), data)
        with self.assertRaises(ValueError):
            pack([16], 4)
        with self.assertRaises(ValueError):
            unpack([1] * 3, 256, 9)

    def test_negative_floor_and_full(self):
        self.assertEqual(region_key(-2, -1), "r.-1.-1.mca")
        self.assertEqual(slot(-2, -1), 4096 - 8)
        self.assertEqual(self.s.block("world", -24, 64, -8), "air")
        self.assertEqual(self.s.block("world", -24, 63, -8), "stone")
        self.assertEqual(self.s.block("world", -24, 64, 1), "missing")
        self.assertIsNone(extract(self.orig.read_bytes(), -1, -1))

    def test_original_unchanged_only_reviewed_voxels(self):
        before = self.orig.read_bytes()
        self.a.put(-27, 64, -8, "quartz_block")
        self.a.put(-28, 63, -8, "air")
        self.a.put(-29, 64, -8, "water")
        self.a.put(-30, 61, -8, "cobblestone")
        filter_scene(self.a)
        temp = self.parent / "out"
        manifest = write_terrain(self.s, self.m, [self.a], temp)
        self.assertEqual(self.orig.read_bytes(), before)
        self.assertEqual(manifest[0]["source"], digest(before))
        path = temp / manifest[0]["path"]
        b = path.read_bytes()
        self.assertEqual(b[4096 : len(before)], before[4096:])
        raw, data = extract(b, -2, -1)
        self.assertEqual(digest(raw), manifest[0]["chunks"]["-2,-1"]["new"])
        self.assertNotIn("isLightOn", data)
        self.assertEqual(data["workshop"], "not a terrain key")
        self.assertEqual(Column(data).at(-30, 61, -8), tile("cobblestone"))
        self.assertEqual(Column(data).at(-30, 63, -8), tile("stone"))
        self.assertEqual(Column(data).at(-31, 63, -8), tile("stone"))
        for kind, h in data["Heightmaps"].items():
            ys = unpack(h, 256, 9).reshape(16, 16)
            self.assertEqual(ys[8, 5], 129)
            self.assertEqual(ys[8, 4], 127)
            self.assertEqual(ys[8, 3], 128 if kind == "OCEAN_FLOOR" else 129)
            self.assertEqual(ys[8, 2], 128)
        with self.assertRaises(FileExistsError):
            write_terrain(self.s, self.m, [self.a], temp)

    def test_do_not_trust_changed_tags_even_with_fresh_digest(self):
        before = self.orig.read_bytes()
        changes = {(-28, 65, -8): tile("quartz_block")}
        patched, _, _h = patch_chunk(self.m, before, -2, -1, changes)
        _, data = extract(before[:8192] + patched, -2, -1)
        data["sections"][6]["survey"] = nbt.String("overwritten")
        with self.assertRaisesRegex(ValueError, "non-terrain"):
            verify_chunk(before, area(data), -2, -1, changes, digest(nbt_bytes(data)))

    def test_never_patch_inventory_or_ticks(self):
        data = chunk(-2, -1)
        for k, b in (
            ("block_entities", -25),
            ("block_ticks", -27),
            ("fluid_ticks", -28),
        ):
            data[k].append(
                nbt.Compound(
                    {
                        "x": nbt.Int(b),
                        "y": nbt.Int(64),
                        "z": nbt.Int(-8),
                        "id": nbt.String("minecraft:chest"),
                    }
                )
            )
            with self.assertRaisesRegex(ValueError, "safe chunk"):
                patch_chunk(
                    self.m, area(data), -2, -1, {(b, 64, -8): tile("quartz_block")}
                )
        self.orig.write_bytes(area(data))
        for i in range(-29, -21):
            self.a.put(i, 64, -8, "stone")
        filter_scene(self.a)
        self.assertFalse(self.a.cells)
        self.assertEqual(self.a.retain[-25, 64, -8][0], "block_entity")
        self.assertEqual(self.a.retain[-28, 64, -8][0], "scheduled_tick")

    def test_unknown_or_missing_world(self):
        with self.assertRaises(ValueError):
            self.s.block("world_fallback", 0, 64, 0)
        with self.assertRaisesRegex(ValueError, "history"):
            self.s.prior("aincrad", (-31, 60, -10, -18, 70, -6))
        flag = self.root / "plugins/CoreProtect/database.db-wal"
        flag.write_bytes(b"not checkpointed")
        with self.assertRaisesRegex(ValueError, "checkpointed"):
            filter_scene(self.a)
        with self.assertRaisesRegex(ValueError, "unreviewed"):
            prepare(self.root, None, self.parent / "nonapproved", ["undead_crypt"])

    def test_reject_bad_record(self):
        data = chunk(-2, -1)
        data["Status"] = nbt.String("minecraft:noise")
        with self.assertRaisesRegex(ValueError, "safe chunk"):
            patch_chunk(self.m, area(data), -2, -1, {})
        data["DataVersion"] = nbt.Int(3956)
        with self.assertRaisesRegex(ValueError, "version"):
            patch_chunk(self.m, area(data), -2, -1, {})
        buf = area(data)
        buf[8196] = 4
        with self.assertRaisesRegex(ValueError, "unsupported"):
            extract(buf, -2, -1)
        with self.assertRaisesRegex(ValueError, "unsupported"):
            extract(buf[:-1], -2, -1)

    def test_order_and_palette(self):
        data = chunk(-2, -1)
        sec = data["sections"][8]["block_states"]
        sec["palette"].extend([encode_state(tile("test" + str(i))) for i in range(15)])
        sec["data"] = pack([0] * 4096, 4)
        changes = {(-28, 65, -8): tile("quartz_block")}
        before = area(data)
        body, _, h = patch_chunk(self.m, before, -2, -1, changes)
        _, mod = extract(before[:8192] + body, -2, -1)
        state = mod["sections"][8]["block_states"]
        self.assertEqual(len(state["palette"]), 17)
        self.assertEqual(len(state["data"]), math.ceil(4096 / 12))
        self.assertEqual(section_grid(state)[1, 8, 4], 16)
        verify_chunk(before, area(mod), -2, -1, changes, h)

    def test_avoid_moving_a_station_or_scheduling_on_fresh_land(self):
        self.a.put(-14, 64, -8, "stone")
        with self.assertRaisesRegex(ValueError, "incomplete"):
            filter_scene(self.a)
        self.a.cells.clear()
        self.a.put(-30, 80, -8, "stone")
        with self.assertRaisesRegex(ValueError, "unprotected"):
            filter_scene(self.a)
        self.a.cells.clear()
        self.a.site["entry"] = [-23, 64, -8]
        with self.assertRaisesRegex(ValueError, "entry drift"):
            filter_scene(self.a)

    def test_overlapping_scenes(self):
        self.a.put(-25, 64, -8, "stone")
        with self.assertRaisesRegex(ValueError, "overlap"):
            write_terrain(self.s, self.m, [self.a, self.a], self.parent / "out")

    def test_never_use_player_history_for_ground_or_adjacent_support(self):
        for x in range(-25, -20):
            self.a.put(x, 64, -8, "stone")
        filter_scene(self.a)
        self.assertEqual(set(self.a.cells), {(-25, 64, -8), (-21, 64, -8)})
        self.assertEqual(self.a.retain[-23, 64, -8][0], "history")
        self.assertEqual(self.a.retain[-24, 64, -8][0], "history_support")

    def test_do_not_overwrite_region_with_owners(self):
        (self.root / "plugins/WorldGuard/worlds/world/regions.yml").write_text(
            json.dumps(
                {
                    "regions": {
                        "qd_block_access_editors": {
                            "owners": {"unique-ids": ["somebody"]},
                            "min": {"x": -26, "y": 60, "z": -10},
                            "max": {"x": -25, "y": 69, "z": -7},
                        },
                        "unknown": {
                            "min": {"x": -29, "y": 60, "z": -10},
                            "max": {"x": -28, "y": 69, "z": -7},
                        },
                    }
                }
            ),
            encoding="utf8",
        )
        for i in range(-30, -24):
            self.a.put(i, 64, -8, "stone")
        filter_scene(self.a)
        self.assertEqual(set(self.a.cells), {(-30, 64, -8), (-27, 64, -8)})

    def test_respect_cold_copy(self):
        with self.assertRaisesRegex(ValueError, "fresh"):
            prepare(self.root, None, self.root / "nested", ["bunker"])
        (self.parent / "server.properties").write_text("isolated=true", encoding="utf8")
        with self.assertRaisesRegex(ValueError, "inside an instance"):
            prepare(self.root, None, self.parent / "out", ["bunker"])

    def test_fluids_and_falling_blocks(self):
        self.a.put(-28, 63, -8, "air")
        self.a.put(-28, 64, -8, "sand")
        with self.assertRaisesRegex(ValueError, "gravity"):
            safety(self.a)
        self.a.put(-28, 64, -8, "water")
        with self.assertRaisesRegex(ValueError, "flow"):
            safety(self.a)
        self.a.put(-28, 64, -8, "air")
        self.a.put(-28, 63, -8, "water")
        safety(self.a)

    def test_protected_blocks_are_not_materials(self):
        for name in (
            "barrier",
            "chest",
            "oak_sign",
            "red_bed",
            "powered_rail",
            "stone_button",
            "mod:mystery",
        ):
            self.assertTrue(fixture(name), name)
        for name in ("barrier", "chest", "oak_sign"):
            with self.assertRaises(ValueError):
                self.m.state(name)
        with self.assertRaises(ValueError):
            self.m.state("stone:invalid=none")

    def test_only_approved_plain_boards(self):
        for t in TERMINALS.values():
            self.assertEqual(len(boards(t.world, {t.marker: t.tile()})), 1)
            with self.assertRaises(ValueError):
                boards("wrong", {t.marker: t.tile()})
            with self.assertRaises(ValueError):
                boards(t.world, {(0, 0, 0): t.tile()})
            self.assertLessEqual(max(map(len, t.lines)), 9)
            self.assertEqual(t.record()["front_text"], t.record()["back_text"])
            for line in t.record()["front_text"]["messages"]:
                self.assertEqual(set(json.loads(line)), {"text"})

    def test_path_must_be_connected(self):
        before = Walk(self.a)
        before.route("clear", self.a.entry(), (-27, 64, -8))
        for z in range(-16, 0):
            for y in range(64, 67):
                self.a.put(-26, y, z, "stone")
        with self.assertRaisesRegex(ValueError, "broken"):
            Walk(self.a).route("wall", self.a.entry(), (-27, 64, -8))


if __name__ == "__main__":
    unittest.main()

"""Run on an isolated host with the generator's Python dependencies."""
from pathlib import Path
from tempfile import TemporaryDirectory
import runpy
import sqlite3
import unittest
import numpy as np

G = runpy.run_path(str(Path(__file__).resolve().parents[1]/"prepare-patrol-sites.py"))


class PatrolTests(unittest.TestCase):
    def test_history(self):
        with TemporaryDirectory() as tmp:
            file=Path(tmp)/"test.db"
            db=sqlite3.connect(file)
            db.executescript("""
                CREATE TABLE co_block (user INT, wid INT, x INT, y INT, z INT, action INT);
                CREATE TABLE co_world (id INT,world TEXT);
                CREATE TABLE co_user (id INT,user TEXT);
                INSERT INTO co_user VALUES (1,'#vine'),(2,'#vineFake'),(3,'ag_QA'),(4,'#water');
                INSERT INTO co_world VALUES (4,'world'), (1,'other');
                INSERT INTO co_block VALUES (1,4,-1,2,0,1),(4,4,-1,3,0,1),(2,4,2,2,2,1),
                    (3,4,2,-50,3,1),(99,4,2,1,4,1),(3,1,1,1,1,1),(3,4,1,1,1,0);
            """)
            db.close()
            places=G["occupied"](file,"world",0,0,24)
            self.assertEqual(places[(-1,0)],[(-1,0,2,3)])
            self.assertEqual(sorted(places[(0,0)]),[(2,2,1,100000),(2,3,1,100000),(2,4,1,100000)])
            with self.assertRaises(ValueError):
                G["occupied"](file,"absent",0,0,24)

    def test_terrain(self):
        h=np.full((16,16),65,dtype=int)
        def sec(y,block): return {"Y":y,"block_states":{"palette":[{"Name":block}]}}
        self.assertTrue(G["surface"]({"sections":[sec(3,"minecraft:stone"),sec(4,"minecraft:grass_block")]},h).all())
        for obj in ("mod:stone","minecraft:chest","minecraft:dirt_path","minecraft:water"):
            self.assertFalse(G["surface"]({"sections":[sec(3,"minecraft:stone"),sec(4,obj)]},h).any())
        self.assertFalse(G["surface"]({"sections":[sec(4,"minecraft:dirt")]},h).any())

    def test_limits(self):
        self.assertTrue(G["has_structure"]({},set()))
        self.assertTrue(G["has_structure"]({"structures":{"References":{"a:town":[30]}}},{"a"}))
        self.assertTrue(G["has_structure"]({"structures":{"starts":{"a:x":{"id":"test"}}}},{"a:x"}))
        self.assertFalse(G["has_structure"]({"structures":{"starts":{"a:x":{"id":"INVALID"}}}},{"a:x"}))
        self.assertIsNone(G["height"]({"Heightmaps":{"WORLD_SURFACE":[0]}}))
        self.assertTrue((G["height"]({"Heightmaps":{"WORLD_SURFACE":[0]*37}})==-64).all())
        with TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                G["prepare"](Path(tmp),Path(tmp)/"config.yml",16,1)


if __name__=='__main__':
    unittest.main()

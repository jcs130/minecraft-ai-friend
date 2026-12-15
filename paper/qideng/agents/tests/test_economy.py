"""Player menu planning has no packet side effects. Negative decisions must precede clicks."""
from collections import Counter
from copy import deepcopy
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from host.contract import Outcome
from host.recipes import BOOK,available
from host.screens import own_slot, room, match_cost, options, Screen, totals


def pile(slot,n,item="oak_planks"):
    return {"slot":slot,"count":n,"itemId":"minecraft:"+item,"plain":True,"max":64}


def craft(kinds,slots,grid=5):
    return {"menu":kinds,"pane":{"size":grid,"slots":[],"type":kinds},"inventory":slots}


class Economy(unittest.TestCase):
    def test_slots(self):
        for kind,offset in (("CRAFTING",9),("WORKBENCH",10),("BARREL",27),("MERCHANT",3)):
            self.assertEqual(own_slot(kind,0),offset+27)
            self.assertEqual(own_slot(kind,9),offset)
            self.assertEqual(set(own_slot(kind,i) for i in range(36)),set(range(offset,offset+36)))
            for x in [True,-1,36,40,3.0,"5"]:
                with self.assertRaises(Outcome):
                    own_slot(kind,x)

    def test_present_recipes(self):
        gear=[pile(1,4),pile(2,8,"cobblestone")]
        quick=craft("CRAFTING",gear)
        desk=craft("WORKBENCH",gear,10)
        self.assertNotIn("minecraft:furnace",[s["itemId"] for s in available(quick)])
        self.assertIn("minecraft:furnace",[s["itemId"] for s in available(desk)])
        self.assertIn("minecraft:crafting_table",[s["itemId"] for s in available(quick)])
        self.assertFalse(available(dict(quick,cursor=pile(0,3))))
        self.assertFalse(available(craft("CRAFTING",[pile(i,5) for i in range(36)])))

    def test_all_plans_conserve_cost_and_have_unique_targets(self):
        for name,recipe in BOOK.items():
            with self.subTest(product=name):
                grid=recipe.arrange(3)
                partial=[]
                for material,targets in grid.items():
                    for _ in targets:
                        partial.append(pile(len(partial),1,material.split(":")[1]))
                source=[x for x in partial]
                plan=recipe.plan(3,partial)
                self.assertEqual(totals(source),Counter({(k,""):len(v) for k,v in grid.items()}))
                outputs=[p for _,targets in plan for p in targets]
                self.assertEqual(set(outputs),{n for points in grid.values() for n in points})
                self.assertEqual(len(outputs),len(set(outputs)))
                self.assertTrue(0<min(outputs)<=max(outputs)<=9)
                with self.assertRaises(Outcome):
                    recipe.plan(3,[*source[:-1],dict(source[-1],plain=False,variant="story_item")])
                with self.assertRaises(Outcome):
                    recipe.plan(3,[*source[:-1],dict(source[-1],slot=40)])

    def test_capacity_special_items_do_not_merge(self):
        ordinary=[pile(i,63) for i in range(27)]
        reserved=[dict(s,plain=False,variant="guild") for s in ordinary]
        self.assertEqual(room(ordinary,27,pile(3,40)),27)
        self.assertEqual(room(reserved,27,pile(3,40)),0)
        self.assertEqual(room(reserved[:-1],27,pile(3,40)),64)

    def test_quote_binds_real_entity_session_cost_and_output(self):
        offer={"index":0,"remaining":2,"buy":[pile(0,1,"emerald")],"sell":pile(2,3,"bread")}
        pane={"uuid":"first","type":"MERCHANT","offers":[offer],"revision":4}
        options({"pane":pane})
        tag=offer["priceTag"]
        result=match_cost(pane,tag,0,"minecraft:bread","first")
        self.assertEqual(result["remaining"],2)
        for key,value in (("remaining",0),("sell",pile(2,1,"bread")),("buy",[pile(0,2,"emerald")]),
                          ("sell",dict(pile(2,3,"bread"),plain=False,variant="renamed"))):
            changed=deepcopy(pane)
            changed["offers"][0][key]=value
            with self.assertRaises(Outcome):
                match_cost(changed,tag,0,"minecraft:bread","first")
        for other in [dict(pane,uuid="second"),dict(pane,revision=5)]:
            with self.assertRaises(Outcome):
                match_cost(other,tag,0,"minecraft:bread",other["uuid"])

    def test_generation_changes_before_a_click(self):
        class Transport:
            window=1
            menu_epoch=7
        class Driver:
            wire=Transport()
        pane={"revision":2,"size":27,"type":"CHEST","slots":[]}
        view={"facts":{"menu":"CHEST","menuRevision":2,"pane":pane}}
        task=Screen(Driver(),None,view)
        task.stable()
        Driver.wire.menu_epoch+=1
        with self.assertRaises(Outcome) as err:
            task.click(0)
        self.assertEqual(err.exception.status,"rejected")
        task.started=True
        with self.assertRaises(Outcome) as mid:
            task.click(0)
        self.assertEqual(mid.exception.status,"unknown")

"""Bounded survival recipes. The actual crafting screen must still produce the advertised item."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from .contract import fail


@dataclass(frozen=True)
class Recipe:
    item: str
    amount: int
    pattern: tuple[tuple[str,...],...]
    @property
    def width(self):
        return max(len(self.pattern),max(map(len,self.pattern)))
    def arrange(self,side):
        if self.width>side:
            fail("workbench_required")
        destinations={}
        for r,row in enumerate(self.pattern):
            for c,kind in enumerate(row):
                if kind:
                    destinations.setdefault(kind,[]).append(1+r*side+c)
        return destinations

    def plan(self,side,items):
        groups=[]
        for kind,targets in self.arrange(side).items():
            # Prefer whole ordinary stacks to avoid touching special items or unnecessary slots.
            valid=[s for s in items if s.get("plain") is True and s["itemId"]==kind and
                   0<=s["slot"]<36 and 0<s["count"]<=s["max"]]
            left=len(targets)
            for s in sorted(valid,key=lambda it:(-it["count"],it["slot"])):
                take=min(s["count"],left)
                groups.append((s,targets[len(targets)-left:len(targets)-left+take]))
                left-=take
                if not left:
                    break
            if left:
                fail("materials_missing")
        return groups


BOOK={}


def add(output,count,diagram,**keys):
    item='minecraft:'+output
    pattern=tuple(tuple('minecraft:'+keys[c] if c!='.' else '' for c in row) for row in diagram.split('/'))
    assert item not in BOOK and all(1<=len(row)<=3 for row in pattern) and 1<=len(pattern)<=3
    BOOK[item]=Recipe(item,count,pattern)


for wood in ('oak','birch','spruce','jungle','acacia','dark_oak','mangrove','cherry','pale_oak'):
    add(wood+'_planks',4,'L',L=wood+'_log')
add('stick',4,'P/P',P='oak_planks')
add('crafting_table',1,'PP/PP',P='oak_planks')
add('chest',1,'PPP/P.P/PPP',P='oak_planks')
add('furnace',1,'CCC/C.C/CCC',C='cobblestone')
add('torch',4,'C/S',C='coal',S='stick')
add('bread',1,'WWW',W='wheat')
add('hay_block',1,'WWW/WWW/WWW',W='wheat')
add('white_bed',1,'WWW/PPP',W='white_wool',P='oak_planks')
add('bowl',4,'P.P/.P.',P='oak_planks')
add('ladder',3,'S.S/SSS/S.S',S='stick')
add('barrel',1,'PSP/P.P/PSP',P='oak_planks',S='oak_slab')
add('oak_slab',6,'PPP',P='oak_planks')
add('oak_door',3,'PP/PP/PP',P='oak_planks')
add('cobblestone_slab',6,'CCC',C='cobblestone')
add('stone_bricks',4,'SS/SS',S='stone')
add('paper',3,'CCC',C='sugar_cane')
add('flower_pot',1,'B.B/.B.',B='brick')
add('glass_pane',16,'GGG/GGG',G='glass')
add('composter',1,'S.S/S.S/SSS',S='oak_slab')
for name,base in (('wooden','oak_planks'),('stone','cobblestone'),('iron','iron_ingot')):
    for suffix,shape in (('pickaxe','MMM/.S./.S.'),('shovel','M/S/S'),('hoe','MM/.S/.S'),('axe','MM/MS/.S')):
        add(name+'_'+suffix,1,shape,M=base,S='stick')


def available(facts):
    if facts.get("menu") not in ("WORKBENCH","CRAFTING") or facts.get("cursor") or facts.get("crafting"):
        return []
    pane=facts.get("pane")
    if not pane or pane.get("slots"):
        return []
    side=2 if pane.get("size")==5 else 3
    totals=Counter()
    for s in facts.get("inventory",()):
        if s.get("plain") is True and 0<=s.get("slot",40)<36:
            totals[s["itemId"]]+=s["count"]
    if sum(1 for s in facts.get("inventory",()) if 0<=s.get("slot",40)<36)>=36:
        return []
    return [{"itemId":r.item,"count":r.amount} for r in BOOK.values()
            if r.width<=side and all(totals[kind]>=len(targets) for kind,targets in r.arrange(side).items())]

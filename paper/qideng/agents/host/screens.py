"""Single-window actions. Paper observations and native events, never server writes or generic clicks."""
from __future__ import annotations
from collections import Counter
import hashlib
import json
import math
import struct

from .actions import (cell, check_item, compact_event, event_since, fail, FACES, held,
                      mark, Outcome, packed, schema, stack, vi)
from .recipes import BOOK, available


SIZES={"CRAFTING":5, "WORKBENCH":10, "CHEST":27, "ENDER_CHEST":27, "BARREL":27, "MERCHANT":3}
OPEN={"minecraft:"+k: m for k,m in (("barrel","BARREL"),("chest","CHEST"),
     ("ender_chest","ENDER_CHEST"),("crafting_table","WORKBENCH"))}
STORAGE={"CHEST","ENDER_CHEST","BARREL"}


def quote(pane,offer):
    key=[pane["revision"],pane["uuid"],offer]
    data=json.dumps(key,sort_keys=True,separators=(",",":")).encode("utf-8")
    return "offer_"+hashlib.sha256(data).hexdigest()[:24]


def options(facts):
    pane=facts.get("pane") or {}
    if pane.get("type")=="MERCHANT":
        for entry in pane.get("offers",()):
            entry["priceTag"]=quote(pane,{k:v for k,v in entry.items() if k!="priceTag"})
    if pane.get("type") in {"WORKBENCH","CRAFTING"}:
        facts["craftOptions"]=available(facts)


def index(n,limit):
    if type(n) is not int or n<0 or n>=limit:
        fail("invalid_slot")
    return n


def own_slot(kind,slot):
    index(slot,36)
    start=9 if kind=="CRAFTING" else SIZES[kind]
    return start+(slot-9 if slot>=9 else 27+slot)


def own(facts):
    return [r for r in facts["inventory"] if 0<=r["slot"]<36]


def variant(s):
    if not s:
        return None
    return (s["itemId"],s.get("variant") if not s.get("plain") else "")


def same(a,b):
    return bool(a and b and variant(a)==variant(b) and a["count"]==b["count"])


def totals(slots):
    balance=Counter()
    for stack_ in slots:
        balance[variant(stack_)]+=stack_["count"]
    return balance


def free_slot(items):
    # Reserve a regular slot for output, excluding the temporary recipe/merchant inputs.
    selected=next((n for n in [*range(9,36),*range(9)] if not stack(items,n)),None)
    if selected is None:
        fail("inventory_full")
    return selected


def room(rows,maximum,source):
    return (maximum-len(rows))*source["max"]+sum(
        r["max"]-r["count"] for r in rows if variant(r)==variant(source))


def match_cost(pane,tag,index_,product,body):
    if pane.get("uuid")!=body or pane.get("type")!="MERCHANT":
        fail("merchant_changed")
    found=next((row for row in pane.get("offers",()) if row["index"]==index_),None)
    if (not found or not isinstance(tag,str) or found["sell"]["itemId"]!=product or
            quote(pane,{k:v for k,v in found.items() if k!="priceTag"})!=tag):
        fail("quote_changed")
    if found["remaining"]<=0:
        fail("sold_out")
    if not 1<=len(found["buy"])<=2 or not all(cost["plain"] and cost["count"]>0 for cost in found["buy"]):
        fail("unsupported_cost")
    return found


class Screen:
    def __init__(self,driver,turn,row):
        self.driver=driver
        self.t=turn
        self.wire=driver.wire
        self.epoch=self.wire.menu_epoch
        self.window=self.wire.window or 0
        self.row=row
        self.kind=row["facts"]["menu"]
        self.rev=row["facts"].get("menuRevision")
        self.started=False

    @property
    def facts(self):
        return self.row["facts"]

    def pane(self):
        pane=self.facts.get("pane") or {}
        if (self.kind not in SIZES or pane.get("revision")!=self.rev or
                pane.get("type")!=self.kind or pane.get("size")!=SIZES[self.kind] or
                self.facts["menu"]!=self.kind or (self.kind=="CRAFTING")!= (self.window==0)):
            raise Outcome("unknown" if self.started else "rejected","screen_not_supported_or_changed")
        return pane

    def stable(self):
        if self.wire.menu_epoch!=self.epoch or (self.wire.window or 0)!=self.window:
            raise Outcome("unknown" if self.started else "rejected","window_changed")
        self.pane()

    def read(self):
        self.row=self.driver._read(self.t,False)
        return self.facts

    def run(self):
        req=self.t.request
        action=req["action"]
        target=req["target"]
        args=req["args"]
        if action=="open":
            return self.open(target,args)
        if type(target.get("revision")) is not int or target["revision"]!=self.rev:
            fail("stale_screen")
        if action=="close":
            schema(target,"revision")
            schema(args)
            if not self.window or self.kind=="CRAFTING":
                fail("no_open_menu")
            if self.kind in {"MERCHANT","WORKBENCH"} and (self.facts.get("pane") or {}).get("slots"):
                fail("inputs_not_empty")
            return self.close()
        self.stable()
        if action=="transfer":
            return self.transfer(target,args)
        if action=="craft":
            return self.craft(target,args)
        if action=="trade":
            return self.trade(target,args)
        if action=="hotbar":
            return self.hotbar(target,args)
        fail("unsupported_action")

    def open(self,target,args):
        schema(target,"at")
        schema(args,"itemId")
        pos=cell(target["at"])
        kind=OPEN.get(check_item(args["itemId"]))
        if not kind or self.kind!="CRAFTING" or self.window or self.facts.get("crafting"):
            fail("not_openable")
        if held(self.facts) or stack(self.facts["inventory"],40):
            fail("empty_hand_required")
        if not self.facts["onGround"] or math.dist(self.facts["position"],pos)>4:
            fail("out_of_reach")
        aim=self.driver.face(self.t,self.row,tuple(i+.5 for i in pos))
        facts=aim["facts"]
        h=facts.get("focus") or {}
        if h.get("at")!=list(pos) or h.get("block")!=args["itemId"]:
            fail("not_visible")
        if kind in STORAGE and not h.get("storeAllowed"):
            fail("storage_not_designated")
        if self.epoch!=self.wire.menu_epoch or held(facts) or stack(facts["inventory"],40):
            fail("hand_or_menu_changed")
        relative=tuple(v-i for v,i in zip(h["hit"],pos))
        payload=vi(0)+packed(pos)+vi(FACES.index(h["face"]))+struct.pack(">fff??",*relative,False,False)
        self.driver._send(self.t,0x42,payload+self.wire.next_block())
        for _ in range(12):
            f=self.read()
            used=event_since(self.row,aim["sequence"],"use",at=list(pos),intent="RIGHT_CLICK_BLOCK")
            opened=event_since(self.row,aim["sequence"],"menu_open",menu=kind)
            if (used and used["blockUse"]=="DENY") or (opened and opened["cancelled"]):
                raise Outcome("failed","server_cancelled",mark(self.row))
            pane=f.get("pane",{})
            if used and opened and pane.get("type")==kind and pane.get("revision")==opened["revision"] and (
                    kind=="ENDER_CHEST" or pane.get("at")==list(pos)) and self.wire.window:
                return mark(self.row,event=compact_event(opened),menu=kind,at=list(pos),revision=opened["revision"])
        raise Outcome("failed","menu_not_confirmed",mark(self.row))

    def close(self):
        if self.epoch!=self.wire.menu_epoch or self.window!=self.wire.window or not self.window or self.facts.get("cursor"):
            raise Outcome("unknown" if self.started else "rejected","cannot_close_safely")
        self.driver._send(self.t,0x13,vi(self.window))
        if self.epoch==self.wire.menu_epoch:
            self.wire.closed_menu()
        for _ in range(10):
            f=self.read()
            if f["menu"]=="CRAFTING" and f.get("menuRevision")!=self.rev and not self.wire.window:
                return mark(self.row,menu=f["menu"],revision=f["menuRevision"])
        raise Outcome("unknown","close_not_confirmed")

    def click(self,raw,button=0,mode=0,*,craft=False):
        self.stable()
        if type(raw) is not int or not 0<=raw<(45 if self.kind=="CRAFTING" else SIZES[self.kind]+36):
            raise Outcome("unknown" if self.started else "rejected","invalid_view_slot")
        seq=self.row["sequence"]
        payload=vi(self.window)+vi(self.wire.state_id)+struct.pack(">hBBBB",raw,button,mode,0,0)
        self.driver._send(self.t,0x12,payload)
        self.started=True
        for _ in range(12):
            self.read()
            self.stable()
            clicked=event_since(self.row,seq,"craft" if craft else "click",slot=raw,revision=self.rev,menu=self.kind)
            if clicked:
                if clicked["cancelled"]:
                    if self.facts.get("cursor") or (self.kind in ("WORKBENCH","CRAFTING","MERCHANT")
                                                        and self.pane()["slots"]):
                        raise Outcome("unknown","screen_action_cancelled_with_inputs",mark(self.row,event=clicked))
                    raise Outcome("failed","click_cancelled",mark(self.row,event=clicked))
                return clicked
        raise Outcome("unknown","click_not_confirmed",mark(self.row,slot=raw))


    def transfer(self,target,args):
        schema(target,"revision","slot")
        schema(args,"direction","itemId","count")
        if self.kind not in STORAGE:
            fail("no_designated_storage")
        direction=args["direction"]
        if direction not in ("deposit","withdraw"):
            fail("invalid_direction")
        putting=direction=="deposit"
        slot=index(target["slot"],36 if putting else 27)
        pocket,box=own(self.facts),self.pane()["slots"]
        src,dst=(pocket,box) if putting else (box,pocket)
        item=stack(src,slot)
        if (not item or item["itemId"]!=check_item(args["itemId"]) or not item["plain"]
                or type(args["count"]) is not int or item["count"]!=args["count"]):
            fail("stack_changed_or_special")
        if room(dst,27 if putting else 36,item)<item["count"]:
            fail("no_space_for_whole_stack")
        moved=totals([item])
        clicked=self.click(own_slot(self.kind,slot) if putting else slot,mode=1)
        pocket2,box2=own(self.facts),self.pane()["slots"]
        left,right=(pocket2,box2) if putting else (box2,pocket2)
        if (self.facts.get("cursor") or stack(left,slot) or totals(left)+moved!=totals(src)
                or totals(right)!=totals(dst)+moved):
            raise Outcome("unknown","storage_delta_not_confirmed",mark(self.row,event=clicked))
        return mark(self.row,event=clicked,at=self.pane().get("at"),itemId=item["itemId"],
                    transferred=item["count"],direction=direction,menu=self.kind)

    def hotbar(self,target,args):
        schema(target,"revision","slot")
        schema(args,"itemId","hotbar")
        if self.kind!="CRAFTING" or self.pane()["slots"]:
            fail("close_menu_first")
        pos=index(target["slot"],36)
        hot=index(args["hotbar"],9)
        if pos==hot:
            fail("already_in_slot")
        before=own(self.facts)
        item=stack(before,pos)
        if not item or item["itemId"]!=check_item(args["itemId"]) or not item["plain"]:
            fail("stack_changed_or_special")
        if stack(before,hot):
            fail("choose_empty_hotbar_slot")
        clicked=self.click(own_slot(self.kind,pos),hot,2)
        if (self.facts.get("cursor") or not same(stack(own(self.facts),hot),item)
                or stack(own(self.facts),pos) or totals(own(self.facts))!=totals(before)):
            raise Outcome("unknown","hotbar_not_confirmed",mark(self.row,event=clicked))
        return mark(self.row,event=clicked,hotbar=hot,transferred=item["count"],itemId=item["itemId"])

    def put_output(self,dest,product):
        if not same(self.facts.get("cursor"),product) or stack(own(self.facts),dest):
            raise Outcome("unknown","output_not_in_hand",mark(self.row))
        self.click(own_slot(self.kind,dest))
        if self.facts.get("cursor") or not same(stack(own(self.facts),dest),product):
            raise Outcome("unknown","output_not_received",mark(self.row))

    def return_inputs(self,reason,before):
        # Vanilla returns uncommitted inputs on a normal close. Never click through a changed screen.
        self.stable()
        if self.facts.get("cursor"):
            raise Outcome("unknown","unexpected_cursor",mark(self.row))
        if self.kind=="CRAFTING":
            self.driver._send(self.t,0x13,vi(0))
            self.read()
        else:
            self.close()
        if (self.facts.get("cursor") or self.facts.get("crafting") or
                totals(own(self.facts))!=totals(before)):
            raise Outcome("unknown","return_of_inputs_unverified",mark(self.row))
        raise Outcome("failed",reason,mark(self.row,inputsReturned=True))

    def craft(self,target,args):
        schema(target,"revision")
        schema(args,"itemId")
        if self.kind not in ("CRAFTING","WORKBENCH") or self.pane()["slots"]:
            fail("empty_crafting_grid_required")
        recipe=BOOK.get(check_item(args["itemId"]))
        if not recipe:
            fail("recipe_not_supported")
        before=own(self.facts)
        dest=free_slot(before)
        plan=recipe.plan(2 if self.kind=="CRAFTING" else 3,before)
        cost=Counter()
        for src,places in plan:
            if not same(stack(own(self.facts),src["slot"]),src):
                self.return_inputs("ingredients_changed",before)
            raw=own_slot(self.kind,src["slot"])
            self.click(raw)
            held_count=src["count"]
            if not same(self.facts.get("cursor"),src) or stack(own(self.facts),src["slot"]):
                raise Outcome("unknown","no_ingredient_pickup",mark(self.row))
            for out in places:
                if stack(self.pane()["slots"],out):
                    raise Outcome("unknown","unexpected_grid_occupant",mark(self.row))
                self.click(out,1)
                expected={**src,"count":1}
                cost[variant(src)]+=1
                held_count-=1
                cursor=self.facts.get("cursor")
                if (not same(stack(self.pane()["slots"],out),expected)
                        or (held_count and not same(cursor,{**src,"count":held_count}))
                        or (not held_count and cursor)):
                    raise Outcome("unknown","grid_change_not_confirmed",mark(self.row))
            if held_count:
                self.click(raw)
                if self.facts.get("cursor") or not same(stack(own(self.facts),src["slot"]),{**src,"count":held_count}):
                    raise Outcome("unknown","remainder_not_returned",mark(self.row))
        product=stack(self.pane()["slots"],0)
        if (not product or product["itemId"]!=recipe.item or product["count"]!=recipe.amount or
                not product["plain"] or stack(own(self.facts),dest) or
                totals(own(self.facts))+cost!=totals(before)):
            self.return_inputs("unexpected_recipe_result",before)
        clicked=self.click(0,craft=True)
        self.put_output(dest,product)
        if self.pane()["slots"] or totals(own(self.facts))+cost!=totals(before)+totals([product]):
            raise Outcome("unknown","recipe_balance_not_confirmed",mark(self.row))
        return mark(self.row,event=clicked,itemId=recipe.item,crafted=recipe.amount,slot=dest,
                    used={k[0]:v for k,v in cost.items()},menu=self.kind,at=self.pane().get("at"))

    def trade(self,target,args):
        schema(target,"uuid","revision","index")
        schema(args,"priceTag","itemId")
        index_=index(target["index"],256)
        tag=args["priceTag"]
        merchant=target["uuid"]
        product=check_item(args["itemId"])
        offer=match_cost(self.pane(),tag,index_,product,merchant)
        if self.pane()["slots"]:
            fail("empty_trade_slots_required")
        before=own(self.facts)
        slot=free_slot(before)
        cost=totals(offer["buy"])
        if not cost<=totals(before):
            fail("insufficient_payment")
        # Never risk returning a named or special stack as part of payment.
        if any(not r["plain"] and any(r["itemId"]==k[0] for k in cost) for r in before):
            fail("ambiguous_payment")
        self.driver._send(self.t,0x34,vi(index_))
        self.started=True
        for _ in range(10):
            self.read()
            self.stable()
            if stack(self.pane()["slots"],2):
                break
        pane=self.pane()
        try:
            match_cost(pane,tag,index_,product,merchant)
        except Outcome:
            self.return_inputs("quote_changed",before)
        result=offer["sell"]
        paid=[s for s in pane["slots"] if s["slot"]<2]
        if (not same(stack(pane["slots"],2),result) or pane["selected"]!=index_
                or any((not stack(paid,c["slot"]) or variant(stack(paid,c["slot"]))!=variant(c)
                        or stack(paid,c["slot"])["count"]<c["count"]) for c in offer["buy"])
                or self.facts.get("cursor") or stack(own(self.facts),slot)
                or totals(own(self.facts))+totals(paid)!=totals(before)):
            self.return_inputs("selection_not_confirmed",before)
        prior=self.row["sequence"]
        self.click(2)
        traded=event_since(self.row,prior,"trade",uuid=merchant,revision=self.rev)
        if not traded or traded["cancelled"] or not same(traded["item"],result):
            raise Outcome("unknown","trade_event_not_confirmed",mark(self.row))
        self.put_output(slot,result)
        self.close()
        if self.facts.get("cursor") or totals(own(self.facts))+cost!=totals(before)+totals([result]):
            raise Outcome("unknown","trade_balance_not_confirmed",mark(self.row))
        return mark(self.row,event=traded,received=result["count"],itemId=product,priceTag=tag,
                    paid={k[0]:v for k,v in cost.items()},uuid=merchant)

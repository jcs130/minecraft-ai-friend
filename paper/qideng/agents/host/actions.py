"""Protocol-777 actions. No teleport, server-side mutation, selector or command passthrough."""
from __future__ import annotations

from collections import deque
import hashlib
import unicodedata
import math
import re
import struct
import time

from .contract import Outcome, fail, now_ms
from .wire777 import vi, string


FACES=("DOWN","UP","NORTH","SOUTH","WEST","EAST")
BLOCK_ID=re.compile(r"minecraft:[a-z0-9_]{1,64}")
CELL=tuple[int,int,int]


def schema(obj,*required):
    if not isinstance(obj,dict) or set(obj)!=set(required):
        fail("invalid_parameters")


def cell(v):
    if not isinstance(v,list) or len(v)!=3 or any(type(i) is not int or abs(i)>29999984 for i in v) or not -2048<=v[1]<=2047:
        fail("invalid_cell")
    return tuple(v)


def packed(pos):
    x,y,z=pos
    return struct.pack(">Q",((x&0x3ffffff)<<38)|((z&0x3ffffff)<<12)|(y&4095))


def check_item(value):
    if not isinstance(value,str) or not BLOCK_ID.fullmatch(value):
        fail("item_id_required")
    return value


def count(rows,item_id):
    return sum(row["count"] for row in rows if row["itemId"]==item_id)


def stack(rows,slot):
    return next((row for row in rows if row["slot"]==slot),None)


def held(facts):
    return stack(facts["inventory"],facts["selectedSlot"])


def find_entity(facts,uid):
    return next((e for e in facts.get("entities",()) if e["uuid"]==uid),None)


def bind_actor(target,seen):
    """Pin a registered body, also across path segments and the turn to face it."""
    if set(target)=={"uuid"}:
        return
    schema(target,"uuid","generation","characterId")
    if (type(target["generation"]) is not int or not 0<target["generation"]<=9007199254740991 or
            not isinstance(target["characterId"],str) or not target["characterId"] or
            not seen or type(seen.get("bodyGeneration")) is not int or
            (seen["bodyGeneration"],seen.get("characterId"))!=(target["generation"],target["characterId"])):
        fail("resident_changed")


def unchanged_body(now,seen):
    return bool(now and not now.get("hostile") and all(type(now.get(k)) is type(seen.get(k)) and now.get(k)==seen.get(k) for k in
                ("uuid","entityId","type","characterId","bodyGeneration")))


def standing(pos):
    return tuple(math.floor(n+(.005 if i==1 else 0)) for i,n in enumerate(pos))


def center(c):
    return c[0]+.5,c[1],c[2]+.5


def step_pairs(facts):
    cells=facts["walkCells"]
    pairs=set()
    for edge in facts.get("stepEdges",()):
        if (not isinstance(edge,list) or len(edge)!=2 or
                any(type(i) is not int or not 0<=i<len(cells) for i in edge)):
            continue
        a,b=(tuple(cells[i]) for i in edge)
        if (len(a)!=3 or len(b)!=3 or not all(type(v) is int for v in a+b) or b[1]-a[1]!=1
                or abs(a[0]-b[0])+abs(a[2]-b[2])!=1):
            continue
        pairs.update(((a,b),(b,a)))
    return pairs


def walk_routes(facts):
    start=standing(facts["position"])
    safe={tuple(c) for c in facts["walkCells"]}
    links=step_pairs(facts)
    q=deque([start])
    routes={start:[]}
    while q:
        c=q.popleft()
        x,y,z=c
        for dy in (0,1,-1):
            for nxt in ((x,y+dy,z+1),(x+1,y+dy,z),(x,y+dy,z-1),(x-1,y+dy,z)):
                if dy and (c,nxt) not in links:
                    continue
                if nxt not in routes and nxt in safe:
                    routes[nxt]=[*routes[c],nxt]
                    q.append(nxt)
    if start not in safe:
        del routes[start]
    return routes


def walk_path(facts,goal):
    return walk_routes(facts).get(goal)


def reachable(facts):
    """Publish only move targets reachable in one request. Renumber edges per sample."""
    if "walkCells" not in facts:
        return
    routes=walk_routes(facts) if (facts.get("onGround") and not facts.get("inWater")
                    and abs(round(facts["position"][1])-facts["position"][1])<=.001) else {}
    pairs=step_pairs(facts)
    keep=[c for c in facts["walkCells"] if tuple(c) in routes and len(routes[tuple(c)])<=8]
    indices={tuple(c):i for i,c in enumerate(keep)}
    if "stepEdges" in facts:
        facts["stepEdges"]=sorted([indices[a],indices[b]] for a,b in pairs if a[1]<b[1] and a in indices and b in indices)
    facts["walkCells"]=keep


def stride(origin,dest):
    """Sample a centred one-block step once per client tick.

    For a rise the first two samples stay behind the face. For a drop
    the feet leave support only after the trailing edge clears the block.
    All transitions end on the observed floor, never in mid-air.
    """
    dy=dest[1]-origin[1]
    if abs(dy)<.04:
        n=max(1,math.ceil(math.dist(origin,dest)/.17))
        for i in range(1,n+1):
            yield tuple(v+(w-v)*i/n for v,w in zip(origin,dest)),True
        return
    if (abs(abs(dy)-1)>.001 or abs(math.hypot(origin[0]-dest[0],origin[2]-dest[2])-1)>.001
            or origin[0]!=dest[0] and origin[2]!=dest[2]):
        raise ValueError("uncentred step")
    y=origin[1]
    up=dy>0
    speed=.42 if up else 0.
    for tick in range(1,13):
        # Horizontal rate stays below walking speed. Use a standing jump
        # and the normal gravity/drag sequence until support is reached.
        fraction=(min(1.,.08*tick+max(0,tick-2)*.055) if up else min(1.,.17*tick))
        if not up and tick<=4:
            grounded=True
        else:
            y+=speed
            speed=(speed-.08)*.98
            grounded=y<=dest[1] and speed<0 and fraction==1.
        if grounded and fraction==1.:
            yield tuple(dest),True
            return
        yield (origin[0]+(dest[0]-origin[0])*fraction,y,origin[2]+(dest[2]-origin[2])*fraction),grounded
    raise ValueError("no landing")


def facing(facts,point):
    x,y,z=facts["position"]
    dx,dy,dz=point[0]-x,point[1]-y-facts.get("eyeHeight",1.62),point[2]-z
    if not all(math.isfinite(v) for v in (dx,dy,dz)) or not .01<math.hypot(dx,dy,dz)<100:
        fail("invalid_point")
    return math.degrees(math.atan2(-dx,dz)), -math.degrees(math.atan2(dy,math.hypot(dx,dz)))


def mark(row,**extra):
    return {"sequence":row["sequence"],"sampledAt":row["sampledAt"],**extra}


def event_since(row,seq,kind,**match):
    return next((r for r in row["events"] if r["seq"]>seq and r["type"]==kind and
                  all(r.get(k)==v for k,v in match.items())),None)


def compact_event(e):
    return {k:v for k,v in e.items() if k not in ("text","name","line")}


def message_id(v):
    return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}",v) is not None


def local_line(name,text,ref):
    if not isinstance(ref,str) or (ref and not message_id(ref)):
        fail("invalid_reply_reference")
    if not isinstance(text,str) or not 1<=len(text)<=80 or text!=text.strip():
        fail("invalid_chat_text")
    normalized=unicodedata.normalize("NFKC",text).casefold()
    # No selectors, commands, markup, hidden characters, credentials or URLs.
    if any(unicodedata.category(c)[0]=="C" or c in "@/§\\<>#" for c in normalized) or (
            normalized.startswith(("!",".")) or re.search(
              r"(?:https?:|www\.|(?:^|\W)(?:login|register|reg|passwd|password|changepass|token|bearer|apikey)(?:\W|$)|口令|令牌|密码|验证码|密钥)",normalized)):
        fail("unsafe_chat_text")
    return "@"+name+" "+text


class Actions:
    actions=("observe","inventory","move","follow","look","equip","place","mine","eat",
             "interact","attack","talk","stop","respawn","hotbar","open","close","transfer","craft","trade","greet","say","consult")

    def __init__(self,wire):
        self.wire=wire
        self.session=wire.session
        self.block_epoch=0
        self.correct=0

    def read(self,detail=True):
        self.correct=self.wire.corrections
        row=self.wire.read(detail)
        if self.correct!=self.wire.corrections:
            fail("resample_after_teleport")
        from .screens import options
        options(row["facts"])
        reachable(row["facts"])
        return row

    def _check(self,t):
        t.check()
        if self.correct!=self.wire.corrections:
            raise Outcome("unknown" if t.entered else "rejected","position_correction")

    def _read(self,t,detail=True):
        self._check(t)
        row=t.verify(self.wire.read(detail))
        self._check(t)
        return row

    def _send(self,t,pid,payload):
        self._check(t)
        t.dispatching()
        self.wire._packet(pid,payload)

    def perform(self,t,row):
        action=t.request["action"]
        target,args=t.request["target"],t.request["args"]
        f=row["facts"]
        if action in {"observe","inventory","stop"}:
            schema(target)
            schema(args)
            if action=="observe":
                return row
            if action=="inventory":
                return mark(row,inventory=f["inventory"],selectedSlot=f["selectedSlot"])
            return mark(row,workPending=False)
        if action=="respawn":
            schema(target)
            schema(args)
            if f["alive"]:
                fail("not_dead")
            self._send(t,0x0c,vi(0))
            for _ in range(18):
                time.sleep(.15)
                new=t.verify(self.wire.read(False))
                if new["facts"]["alive"] and new["facts"]["health"]>0:
                    return mark(new,position=new["facts"]["position"],health=new["facts"]["health"])
            raise Outcome("unknown","respawn_unverified")
        if not f["alive"]:
            fail("not_alive")
        if f.get("cursor"):
            fail("clear_cursor_first")
        if action in {"open","close","hotbar","transfer","craft","trade"}:
            from .screens import Screen
            return Screen(self,t,row).run()
        if f["menu"]!="CRAFTING" or self.wire.window or f.get("crafting"):
            fail("menu_open")
        if action=="consult":
            return self.consult(t,row,target,args)
        if action=="say":
            return self.say(t,row,target,args)
        if action=="move":
            schema(target,"at")
            schema(args)
            return self.move(t,row,cell(target["at"]))
        if action=="follow":
            schema(args)
            bind_actor(target,find_entity(f,target.get("uuid")))
            return self.follow(t,row,target["uuid"])
        if action=="look":
            schema(target,"at")
            schema(args)
            c=cell(target["at"])
            after=self.face(t,row,tuple(i+.5 for i in c))
            return mark(after,focus=after["facts"]["focus"],yaw=after["facts"]["yaw"],pitch=after["facts"]["pitch"])
        if action=="equip":
            schema(target,"slot")
            schema(args,"itemId")
            slot=target["slot"]
            if type(slot) is not int or not 0<=slot<=8:
                fail("hotbar_slot_required")
            before=stack(f["inventory"],slot)
            if (before["itemId"] if before else "minecraft:air")!=check_item(args["itemId"]):
                fail("slot_changed")
            self._send(t,0x36,struct.pack(">h",slot))
            for _ in range(4):
                end=self._read(t,False)
                if end["facts"]["selectedSlot"]==slot and held(end["facts"])==before:
                    return mark(end,selectedSlot=slot,stack=before)
            raise Outcome("failed","equip_not_observed")
        if action in ("mine","place"):
            return self.block(t,row,action,target,args)
        if action=="eat":
            return self.eat(t,row,target,args)
        if action in ("attack","interact","talk","greet"):
            return self.entity(t,row,action,target,args)
        fail("unsupported_action")

    def consult(self,t,row,target,args):
        """One finite prompt, for the same personal body, through normal command permission."""
        schema(target,"uuid","generation","companionId")
        schema(args,"topic")
        facts=row["facts"]
        if facts.get("canConsultCompanion") is not True:
            fail("companion_questions_disabled")
        body=facts.get("companion")
        uid=target["uuid"]
        generation=target["generation"]
        actor=target["companionId"]
        if (not isinstance(body,dict) or body.get("state")!="present"
                or not message_id(uid) or uid!=body.get("bodyUuid")
                or type(generation) is not int or not 0<generation<=9007199254740991
                or type(body.get("generation")) is not int or generation!=body["generation"]
                or not isinstance(actor,str) or not re.fullmatch(r"buddy_[a-f0-9]{32}",actor)
                or actor!=body.get("actorId")):
            fail("companion_not_current")
        if math.dist(body["position"],facts["position"])>8:
            fail("out_of_reach")
        topic=args["topic"]
        if topic not in ("hello","work","care","direction","health","safety","food","teach","memory"):
            fail("unknown_topic")
        rid=t.request["requestId"]
        self._send(t,7,string(f"partner consult {actor} {uid} {generation} {topic} {rid}"))
        end,e=self.await_event(t,row["sequence"],"partner_reply",2,operationId=rid,intent=topic)
        if (e.get("uuid")!=uid or e.get("actorId")!=actor or e.get("cancelled") is not False
                or type(e.get("bodyGeneration")) is not int or e["bodyGeneration"]!=generation
                or not isinstance(e.get("text"),str) or not 0<len(e["text"].strip())<=96
                or type(e.get("occurredAt")) is not int or not row["sampledAt"]<=e["occurredAt"]<=end["sampledAt"]
                or type(e.get("voiceQueued")) is not bool):
            raise Outcome("unknown","companion_receipt_mismatch")
        return mark(end,event=compact_event(e),answered=True)

    def say(self,t,row,target,args):
        schema(target,"uuid")
        schema(args,"text","replyTo")
        if row["facts"].get("nearbyChat") is not True:
            fail("nearby_disabled")
        who=find_entity(row["facts"],target["uuid"])
        if not who or who.get("type")!="minecraft:player" or not re.fullmatch(r"[A-Za-z0-9_]{1,16}",who.get("name","")):
            fail("target_not_visible")
        text,ref=args["text"],args["replyTo"]
        line=local_line(who["name"],text,ref)
        request=t.request
        intent={"operationId":request["requestId"],"listenerUuid":who["uuid"],"replyTo":ref,
                "digest":hashlib.sha256(line.encode("utf8")).hexdigest(),
                **{k:request[k] for k in ("expiresAt","worldKey","worldUuid")}}
        self._check(t)
        expect=t.verify(self.wire._query("chatIntent",False,2,intent=intent))
        if expect.get("type")!="chat_expectation" or expect.get("operationId")!=request["requestId"]:
            fail("chat_unconfirmed")
        if expect["reason"]!="expected":
            fail(expect["reason"])
        self._send(t,0x09,string(line)+struct.pack(">qq",now_ms(),0)+bytes(6))
        result,event=self.await_event(t,expect["sequence"],"chat_sent",3,
                operationId=request["requestId"],listenerUuid=who["uuid"])
        if not message_id(event.get("messageId")) or event.get("scope")!="nearby" or event.get("replyTo")!=ref:
            raise Outcome("unknown","uncorrelated_speech")
        return mark(result,event=compact_event(event),acceptedByChannel=True)

    def face(self,t,row,point):
        yaw,pitch=facing(row["facts"],point)
        pose=row["facts"]
        dy=(yaw-pose["yaw"]+180)%360-180
        dp=pitch-pose["pitch"]
        # Interpolate the single look across client ticks. Never write the prior position
        # in a rotation packet. A teleport or a server correction invalidates this turn.
        steps=max(1,math.ceil(max(abs(dy),abs(dp))/23))
        for i in range(1,steps+1):
            self._send(t,0x20,struct.pack(">ffB",pose["yaw"]+dy*i/steps,pose["pitch"]+dp*i/steps,int(pose["onGround"])))
            time.sleep(.052)
        for _ in range(4):
            after=self._read(t)
            facts=after["facts"]
            if abs((facts["yaw"]-yaw+180)%360-180)<=.25 and abs(facts["pitch"]-pitch)<=.25:
                return after
        raise Outcome("failed","look_not_observed",mark(after,yaw=facts["yaw"],pitch=facts["pitch"]))

    def move(self,t,row,goal,*,following=None):
        start=row["facts"]["position"]
        if not row["facts"]["onGround"] or row["facts"].get("inWater") or abs(round(start[1])-start[1])>.001:
            fail("level_ground_required")
        path=walk_path(row["facts"],goal)
        if path is None:
            fail("no_visible_path")
        if not path:
            if math.dist(start,center(goal))<.22:
                return mark(row,before=start,after=start,steps=0)
            path=[goal]
        if len(path)>8:
            fail("shorten_route")
        changes=0
        for index,nxt in enumerate(path):
            f=row["facts"]
            origin=f["position"]
            here=standing(origin)
            dest=center(nxt)
            if (not f["onGround"] or list(nxt) not in f["walkCells"] or f.get("inWater")
                    or abs(origin[1]-here[1])>.001
                    or abs(here[0]-nxt[0])+abs(here[2]-nxt[2])>1
                    or (here[1]!=nxt[1] and (here,nxt) not in step_pairs(f))):
                raise Outcome("failed","path_changed",mark(row,steps=index,position=origin))
            if here[1]!=nxt[1]:
                if math.dist(origin,center(here))>.001:
                    # Do not clip a ledge when starting off-centre. Recheck
                    # both endpoints after ordinary centring on this block.
                    row=self._stride(t,index,origin,center(here))
                    self.check_follow(row,following,index)
                    f=row["facts"]
                    origin=f["position"]
                    if ((here,nxt) not in step_pairs(f) or not f["onGround"]
                            or math.dist(origin,center(here))>.001):
                        raise Outcome("failed","path_changed",mark(row,steps=index,position=origin))
                changes+=1
            elif math.dist(origin,dest)>1.6:
                raise Outcome("failed","path_changed",mark(row,steps=index,position=origin))
            row=self._stride(t,index,origin,dest)
            self.check_follow(row,following,index+1)
        return mark(row,before=start,after=row["facts"]["position"],steps=len(path),elevationSteps=changes)

    def _stride(self,t,index,origin,dest):
        yaw=math.degrees(math.atan2(origin[0]-dest[0],dest[2]-origin[2]))
        for loc,on_ground in stride(origin,dest):
            self._send(t,0x1f,struct.pack(">dddffB",*loc,yaw,0.0,on_ground))
            time.sleep(.055)
        row=self._read(t)
        f=row["facts"]
        if (not f["alive"] or not f["onGround"] or f["inWater"] or
                standing(f["position"])!=standing(dest) or math.dist(f["position"],dest)>.2):
            raise Outcome("failed","walk_not_observed",mark(row,steps=index,position=f["position"]))
        return row

    @staticmethod
    def check_follow(row,original,steps):
        if original and not unchanged_body(find_entity(row["facts"],original["uuid"]),original):
            raise Outcome("failed","follow_target_changed",mark(row,steps=steps,position=row["facts"]["position"]))

    def follow(self,t,row,uid):
        f=row["facts"]
        who=find_entity(f,uid)
        if not who or who["hostile"]:
            fail("no_visible_ally")
        pos=who["position"]
        if math.dist(f["position"],pos)<=2.5:
            return mark(row,steps=0,position=f["position"],reached=True)
        choices=sorted((c for c in f["walkCells"] if math.dist(center(c),pos)>=1.35),
                       key=lambda c:math.dist(center(c),pos))
        routes=walk_routes(f)
        goal=next((tuple(c) for c in choices if routes.get(tuple(c)) and len(routes[tuple(c)])<=8 and
                   math.dist(center(c),pos)<math.dist(f["position"],pos)-.3),None)
        if not goal:
            fail("no_visible_approach")
        proof=self.move(t,row,goal,following=who.copy())
        end=self._read(t)
        self.check_follow(end,who,proof["steps"])
        who=find_entity(end["facts"],uid)
        d=math.dist(end["facts"]["position"],who["position"]) if who else None
        return {**proof,"uuid":uid,"reached":d is not None and d<=2.5,"remaining":d}


    def await_event(self,t,seq,kind,timeout,**match):
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            snap=self._read(t,False)
            ev=event_since(snap,seq,kind,**match)
            if ev:
                if ev["cancelled"]:
                    raise Outcome("failed","server_cancelled",mark(snap,event=compact_event(ev)))
                return snap,ev
            time.sleep(.045)
        raise Outcome("unknown","no_server_event",{"since":seq,"expected":kind})

    def block(self,t,row,act,target,args):
        schema(target,"at")
        schema(args,"itemId")
        pos=cell(target["at"])
        item=check_item(args["itemId"])
        f=row["facts"]
        here=standing(f["position"])
        if not f["onGround"] or math.dist(center(here),center(pos))>4 or (here[0],here[2])==(pos[0],pos[2]):
            fail("unsafe_or_out_of_reach")
        if act=="place":
            before=held(f)
            if not before or before["itemId"]!=item or not before["block"]:
                fail("wrong_stack")
            # Place on a visible supporting top face. Do not target a container, bed or moving block.
            point=(pos[0]+.5,pos[1]-.025,pos[2]+.5)
        else:
            point=tuple(i+.5 for i in pos)
        # Keep the exact visible face when the preceding placement is already under the cursor.
        aimed=row if act=="mine" and f.get("focus",{}).get("at")==list(pos) else self.face(t,row,point)
        facts=aimed["facts"]
        aim=facts["focus"]
        if not aim:
            fail("no_hit")
        at=cell(aim["at"])
        face=FACES.index(aim["face"])
        safe=re.fullmatch(r"minecraft:(?:dirt|grass_block|cobblestone|stone|stone_bricks|sandstone|"
                          r"bricks|netherrack|end_stone|sand|gravel|andesite|diorite|granite|clay|"
                          r"(?:[a-z]+_)*(?:log|planks|wool|terracotta|ore|leaves))",item)
        if not safe and not (act=="place" and item in ("minecraft:crafting_table","minecraft:barrel","minecraft:chest","minecraft:furnace")):
            fail("unsupported_block")
        if act=="place":
            if aim["face"]!="UP" or not aim["nextEmpty"] or cell(aim["next"])!=pos or held(facts)!=before:
                fail("obstructed_or_stack_changed")
            if not re.fullmatch(r"minecraft:(?:grass_block|dirt|dirt_path|stone|cobblestone|sand|gravel|"
                                r"stone_bricks|[a-z_]+_planks|[a-z_]+_log|bricks|sandstone)",aim["block"]):
                fail("support_not_buildable")
            rel=tuple(a-b for a,b in zip(aim["hit"],at))
            payload=vi(0)+packed(at)+vi(face)+struct.pack(">fff??",*rel,False,False)
            self._send(t,0x42,payload+self.wire.next_block())
            end,ev=self.await_event(t,aimed["sequence"],"place",1.2,at=list(pos))
            diff=count(f["inventory"],item)-count(end["facts"]["inventory"],item)
            if ev["block"]!=item or diff!=1:
                raise Outcome("unknown","block_or_count_disagrees",mark(end,event=compact_event(ev),consumed=diff))
            return mark(end,event=compact_event(ev),consumed=diff)
        if at!=pos or aim["block"]!=item:
            fail("block_changed")
        speed=aim.get("breakSpeed",0)
        if speed<=0 or speed<1/120:
            fail("unsuitable_tool")
        ticks=math.ceil(1/speed)
        if t.request["expiresAt"]-time.time_ns()//1_000_000 < ticks*56+1200:
            fail("insufficient_time")
        def packet(action):
            return vi(action)+packed(at)+bytes([face])+self.wire.next_block()
        self._send(t,0x29,packet(0))
        # Read current block and notices during the real break delay, abort if the block changed.
        try:
            deadline=time.monotonic()+ticks*.055
            while time.monotonic()<deadline:
                time.sleep(min(.20,max(.01,deadline-time.monotonic())))
                current=self._read(t)
                if event_since(current,aimed["sequence"],"break",at=list(pos)):
                    break
                focus=current["facts"].get("focus",{})
                if focus.get("at")!=list(pos) or focus.get("block")!=item:
                    raise Outcome("unknown","block_changed_during_break")
            else:
                self._send(t,0x29,packet(3))
        except Exception:
            if self.correct==self.wire.corrections and not self.wire.stop.is_set():
                self.wire._packet(0x29,packet(2))
            raise
        end,ev=self.await_event(t,aimed["sequence"],"break",1.5,at=list(pos),block=item)
        return mark(end,event=compact_event(ev))

    def eat(self,t,row,target,args):
        schema(target)
        schema(args,"itemId")
        item=check_item(args["itemId"])
        f=row["facts"]
        before=held(f)
        if not before or not before["edible"] or before["itemId"]!=item:
            fail("food_not_held")
        if item in {"minecraft:spider_eye","minecraft:rotten_flesh","minecraft:chorus_fruit","minecraft:pufferfish",
                    "minecraft:poisonous_potato","minecraft:suspicious_stew","minecraft:chicken"}:
            fail("unsafe_food")
        if f["food"]>=20:
            fail("not_hungry")
        self._send(t,0x43,vi(0)+self.wire.next_block()+struct.pack(">ff",f["yaw"],f["pitch"]))
        try:
            end,ev=self.await_event(t,row["sequence"],"consume",3.8,itemId=item)
        finally:
            if self.correct==self.wire.corrections and not self.wire.stop.is_set():
                self.wire._packet(0x29,vi(6)+packed((0,0,0))+b"\x00"+self.wire.next_block())
        after=end["facts"]
        diff=count(f["inventory"],item)-count(after["inventory"],item)
        if diff!=1:
            raise Outcome("unknown","consume_count_not_confirmed")
        return mark(end,event=compact_event(ev),consumed=diff,foodBefore=f["food"],foodAfter=after["food"])

    def entity(self,t,row,act,target,args):
        if act=="talk":
            schema(target,"uuid","generation")
            schema(args,"topic")
        elif act in ("interact","greet"):
            schema(args)
            bind_actor(target,find_entity(row["facts"],target.get("uuid")))
        else:
            schema(target,"uuid")
            schema(args)
        uid=target["uuid"]
        f=row["facts"]
        seen=find_entity(f,uid)
        if not seen:
            fail("entity_not_visible")
        dist=math.dist(seen["position"],f["position"])
        if act=="talk":
            key=seen.get("characterId","")
            if (not re.fullmatch(r"[a-z0-9_-]{2,48}",key) or type(target["generation"]) is not int or
                    target["generation"]!=seen.get("bodyGeneration")):
                fail("not_current_resident")
            if dist>(4 if key.startswith("shop-") else 8):
                fail("out_of_reach")
            if args["topic"] not in ("hello","work"):
                fail("unknown_topic")
            # Server resolves the actual visible body with its recorded generation.
            rid=t.request["requestId"]
            self._send(t,7,string(f"partner visit {uid} {target['generation']} {args['topic']} {rid}"))
            _,queued=self.await_event(t,row["sequence"],"resident_queue",1.5,uuid=uid,operationId=rid)
            try:
                end,ev=self.await_event(t,queued["seq"],"resident_reply",4.4,
                                        uuid=uid,characterId=key,bodyGeneration=target["generation"],
                                        operationId=rid,topic=args["topic"])
            except Outcome as e:
                if e.reason=="no_server_event":
                    raise Outcome("failed","no_reply_observed") from None
                raise
            return mark(end,event=compact_event(ev),answered=True)
        if dist>2.95:
            fail("out_of_reach")
        if act=="attack" and not seen["hostile"]:
            fail("not_hostile")
        if act in ("greet","interact") and seen["type"]!="minecraft:villager":
            fail("not_a_merchant")
        point=seen["position"][:]
        point[1]+=seen["eyeHeight"]*.75
        aimed=self.face(t,row,point)
        now=find_entity(aimed["facts"],uid)
        if (not now or now["entityId"]!=seen["entityId"] or
                (act in ("interact","greet") and not unchanged_body(now,seen)) or
                math.dist(aimed["facts"]["position"],now["position"])>2.95):
            fail("entity_moved")
        eid=vi(now["entityId"])
        if act=="greet":
            if held(aimed["facts"]) or stack(aimed["facts"]["inventory"],40):
                fail("empty_hand_required")
            # Native sneak + right-click discovers a previously unregistered shopkeeper.
            # Don't assert which topic the resident chose, or attach a request ID to unrelated speech.
            try:
                self._send(t,0x2b,b"\x20")
                time.sleep(.07)
                self._send(t,0x1a,eid+b"\x00\x00\x01")
            finally:
                if not self.wire.stop.is_set():
                    self.wire._packet(0x2b,b"\x00")
            for _ in range(40):
                latest=self._read(t)
                speaker=find_entity(latest["facts"],uid)
                if not speaker or speaker["entityId"]!=seen["entityId"] or self.wire.window:
                    break
                ev=event_since(latest,aimed["sequence"],"resident_reply",uuid=uid,
                    characterId=speaker.get("characterId"),bodyGeneration=speaker.get("bodyGeneration"))
                if ev and not ev.get("cancelled") and not ev.get("operationId") and speaker.get("bodyGeneration",0)>0:
                    return mark(latest,event=compact_event(ev),heard=True)
            raise Outcome("failed","no_greeting_heard")
        if act=="attack":
            if not now["hostile"]:
                fail("not_hostile")
            self._send(t,0x01,eid)
            end,ev=self.await_event(t,aimed["sequence"],"hit",.9,uuid=uid)
            if ev["damage"]<=0:
                raise Outcome("failed","no_damage",mark(end,event=compact_event(ev)))
        else:
            self._send(t,0x1a,eid+b"\x00\x00\x00")
            end,ev=self.await_event(t,aimed["sequence"],"interact",1.3,uuid=uid)
        return mark(end,event=compact_event(ev),menu=end["facts"]["menu"])

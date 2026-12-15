"""Bounded local skill. Derive the next step from live facts; yield on uncertainty."""
from __future__ import annotations
from dataclasses import dataclass
import math
import uuid

from .actions import center, walk_routes


@dataclass(frozen=True)
class Proposal:
    action:str
    target:dict
    args:dict


class Visit:
    """Find an actual nearby resident on foot and hear about work. Never commandeer a resident."""
    def __init__(self):
        self.chosen=None
        self.stopped=None
        self.previous_distance=None
        self.world=None
        self.remaining=6

    def pause(self,reason):
        self.stopped=reason
        return None

    def choose(self,row):
        if self.stopped is not None:
            return None
        identity=tuple(row[k] for k in ("serverId","bodyUuid","actorId","generation","worldKey","worldUuid"))
        if not self.world:
            self.world=identity
        elif self.world!=identity:
            return self.pause("location_changed")
        facts=row["facts"]
        if (row.get("sceneIncomplete") or not facts["alive"] or facts["menu"]!="CRAFTING"
                or not facts["onGround"] or facts.get("cursor") or self.remaining<=0):
            return self.pause("not_ready")
        if (facts["health"]<8 or facts["food"]<=5 or facts["fireTicks"]>0 or
                any(e["hostile"] and math.dist(facts["position"],e["position"])<6 for e in facts["entities"])):
            return self.pause("unsafe")
        options=[]
        routes=walk_routes(facts)
        for e in facts["entities"]:
            if (not e.get("characterId") or e.get("bodyGeneration",0)<=0 or e["hostile"]
                    or (self.chosen and self.chosen!=(e["uuid"],e["bodyGeneration"]))):
                continue
            distance=math.dist(facts["position"],e["position"])
            # Approach for a face-to-face exchange when a visible, clear route exists.
            closer=any(1.35<=math.dist(center(c),e["position"])<distance-.3 and routes.get(tuple(c)) and len(routes[tuple(c)])<=8
                       for c in facts["walkCells"])
            if closer or distance<=3.5:
                options.append((distance,e["characterId"],e))
        if not options:
            return self.pause("no_reachable_resident")
        distance,_,e=min(options,key=lambda opt:opt[:2])
        self.remaining-=1
        self.chosen=(e["uuid"],e["bodyGeneration"])
        if distance>3.5:
            if self.previous_distance is not None and self.previous_distance-distance<.25:
                return self.pause("no_progress")
            self.previous_distance=distance
            return Proposal("follow",{"uuid":e["uuid"]},{})
        return Proposal("talk",{"uuid":e["uuid"],"generation":e["bodyGeneration"]},{"topic":"work"})

    def accept(self,p,result):
        if (result["status"]!="completed" or not result["verified"] or not result["terminal"]
                or result["action"]!=p.action):
            return self.pause("unconfirmed")
        evidence=result["evidence"]
        if p.action=="talk":
            event=evidence.get("event",{})
            if (event.get("type")!="resident_reply" or event.get("uuid")!=p.target["uuid"]
                    or event.get("bodyGeneration")!=p.target["generation"]
                    or event.get("operationId")!=result["requestId"] or event.get("topic")!=p.args["topic"]):
                return self.pause("reply_unbound")
            return self.pause("heard_resident")
        if (p.action!="follow" or evidence.get("uuid")!=p.target["uuid"] or
                not evidence.get("steps") or evidence.get("before")==evidence.get("after")):
            return self.pause("no_movement")

    def run(self,body,notice=lambda r:None):
        while self.stopped is None:
            proposal=self.choose(body.observe())
            if proposal is None:
                break
            rid=uuid.uuid4().hex
            notice({"phase":"planned","action":proposal.action,"requestId":rid})
            result=body.act(rid,proposal.action,target=proposal.target,args=proposal.args)
            notice({"phase":"result","requestId":rid,"action":proposal.action,"status":result["status"]})
            self.accept(proposal,result)
        return self.stopped

"""Ordinary 777 owner with explicit question permission. No automatic consent."""
from replay import (Actions,Controller,LocalPlayer,assert_clean,operation,options,prepare_run,register)
from partner import emit,step,buddy
from host.process import welcome
import time
import uuid


def run(lab,seat):
    with lab.run():
        wire=LocalPlayer(*seat)
        try:
            wire.connect(before_auth=lambda p:register(lab,p))
            lab.send("time set day")
            lab.send("tp QdCity 8.5 -60 8.5")
            lab.wait("Teleported QdCity")
            time.sleep(.65)
            ctrl=Controller(Actions(wire),lab.home/"consult.sqlite3")
            try:
                assert "consult" in welcome(ctrl)["methods"]
                assert buddy(wire.read())=={}
                def query(partner,topic):
                    target={"uuid":partner["bodyUuid"],"generation":partner["generation"],"companionId":partner["actorId"]}
                    return operation(wire.read(),"ask_"+uuid.uuid4().hex,"consult",target=target,args={"topic":topic})
                # This opt-in belongs to a synthetic ordinary owner, never to the model.
                emit(wire,"on")
                current=buddy(step(wire,lambda row:buddy(row).get("state")=="present","invited"))
                req=query(current,"direction")
                res=ctrl.execute(req)
                assert res["status"]=="completed" and res["verified"],(res["status"],res["reason"])
                assert res["evidence"]["answered"] and "text" not in res["evidence"]["event"]
                assert ctrl.result(req["requestId"])["status"]=="completed" and ctrl.execute(req)["replayed"]
                answered=[e for e in wire.read()["events"] if e.get("operationId")==req["requestId"]]
                assert len(answered)==1 and answered[0]["text"] and answered[0]["intent"]=="direction"
                assert not answered[0]["voiceQueued"] and answered[0]["actorId"]==current["actorId"]
                print("PASS owner direction original ID, text once, voice off, receipt redacted",flush=True)
                assert ctrl.execute(query(current,"allow"))["reason"]=="unknown_topic"
                assert not buddy(wire.read())["careConsent"]
                other=dict(current,actorId="buddy_"+uuid.uuid4().hex)
                assert ctrl.execute(query(other,"food"))["reason"]=="companion_not_current"
                emit(wire,"off")
                step(wire,lambda row:buddy(row).get("state")=="paused","pause")
                assert ctrl.execute(query(current,"work"))["reason"]=="companion_not_current"
                time.sleep(1.9)
                emit(wire,"on")
                fresh=buddy(step(wire,lambda row:buddy(row).get("state")=="present","new lease"))
                assert fresh["actorId"]==current["actorId"] and fresh["generation"]>current["generation"]
                assert ctrl.execute(query(current,"hello"))["reason"]=="companion_not_current"
                # Verify the command-side barrier independently of the driver's checks.
                rid="old_"+uuid.uuid4().hex
                emit(wire,"consult "+current["actorId"]+" "+current["bodyUuid"]+" "+str(current["generation"])+" food "+rid)
                denied=step(wire,lambda row:any(e.get("operationId")==rid for e in row["events"]),"stale command")
                denial=[e for e in denied["events"] if e.get("operationId")==rid]
                assert len(denial)==1 and denial[0]["cancelled"] and not any(k in denial[0] for k in ("actorId","uuid","text"))
                new=ctrl.execute(query(fresh,"safety"))
                assert new["status"]=="completed",new["reason"]
                assert not buddy(wire.read())["careConsent"]
                print("PASS no cross-owner, stale body or consent mutation; same actor on resumed body",flush=True)
            finally:
                ctrl.close()
        finally:
            wire.close()
            time.sleep(1.5)


if __name__=="__main__":
    lab,seat=prepare_run(options())
    conf=lab.home/"plugins/QidengAgents/config.yml"
    conf.write_text(conf.read_text("ascii").replace("account: QdCity","account: QdCity\n    personal-companion: true")+"welcome-partner: false\n","ascii")
    try:
        run(lab,seat)
    finally:
        assert_clean(lab)

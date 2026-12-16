"""A hosted ordinary buyer and an independent observer, disposable loopback only."""
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
import village as t
# The commons and agent test suites both name their test driver replay.py.
# Keep the commons reference held by yard; load agent imports from their own directory.
commons_driver=sys.modules.pop("replay")
sys.path.insert(0,str(t.ROOT / "agents/it"))
import frontier_trade as trade
from replay import Client

def main(purchase=trade.purchase):
    args=t.yard.base.options()
    lab,udp=t.prepare(args,False,35)
    folder=lab.home / "plugins/QidengAgents"
    folder.mkdir()
    account="QdCity"
    body=str(Client(0,account).uuid)
    (folder/"config.yml").write_text(
        "realm: test-city\nhosted:\n  kirito_test:\n    account: QdCity\n    uuid: "+body+"\npartners: true\n","ascii")
    seat=(folder/"host","test-city","kirito_test",account,body)
    try:
        with lab.run(),trade.synthetic(lab,seat) as profile,trade.HostedPlayer(profile) as customer:
            t.yard.base.voice.check_udp(lab.proc.pid,udp)
            lab.send("time set day")
            lab.send("weather clear")
            spectator,view=t.enter(lab,"QdOther",2)
            view.pack(True)
            for town in t.TOWNS:
                style,x,y,_=town
                t.yard.send(lab,f"tp QdOther {x+.5} {y} 18.5","Teleported QdOther",45)
                t._settled(lab,x,False)
                owner=t._single(lab,f"qd_worker_{style}_0")
                key=f"s{style}0"
                view.check_face(owner,key,True)
                purchase(lab,customer,town)
                view.check_face(owner,key,True)
                live=t.stats(lab,key)
                assert live["actor"]==key and live["eid"]==view.window.entities[owner]
                assert live["packs"]==1 and live["private"]==0
                print("PASS same shopkeeper seen in costume and in authenticated trade",key,flush=True)
            assert trade.events(lab)==3
            spectator.check()
            spectator.close()
            lab.peers.remove(spectator)
        t.shops(lab)
        t.clean(lab)
    finally:
        t.yard.base.assert_clean(lab)

if __name__=="__main__":
    main()

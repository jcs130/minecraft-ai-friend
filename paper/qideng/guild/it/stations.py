"""Visit the old first-room markers and all active expedition entrances on a disposable map."""
from expeditions import prepare, loaded, yard, t, travel, use, press, artificial, depart, SITES, run


def main():
    lab,udp=prepare(yard.base.options())
    try:
        with lab.run():
            loaded(lab)
            p,v=t.enter(lab)
            artificial(lab)
            for i,site in enumerate(SITES[1:]):
                if site["id"]!="illager_camp":
                    x,y,z=site["rooms"][0]["center"]
                    old=(x-4,y,z-2) if site["id"]=="sunken_dynasty" else (x,y,z+2)
                    travel(lab,p.name,(old[0],y,old[2]-1))
                    page=use(v,old,"副本入口")
                    assert "回地面集合点" in str(page["actions"])
                    press(v,page,"留在这里")
                    print("PASS historic switch",site["id"],flush=True)
                run(lab,p,v,site,(i+1)%3)
            depart(lab,p,0)
        t.clean(lab)
    finally:yard.base.assert_clean(lab)


if __name__=="__main__":main()

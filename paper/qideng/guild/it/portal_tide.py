"""Keep one anonymous website open during actual 777 construction, disconnect and shared recovery."""
import os
import sys
from portal_link import ROOT,Site
from tide import battle,build,depart,fixture,loaded,resume,t,yard

sys.path.insert(0,str(ROOT/"tests"))
from browser import chromium,shot,sync_playwright


def visible(page,selector,text):
    page.locator(selector).filter(has_text=text).first.wait_for(state="visible",timeout=35_000)
    assert "QdCity" not in page.locator("body").inner_text()
    assert "QdOther" not in page.locator("body").inner_text()


def check(site,page):
    body=site.get("world")
    assert 'QdCity' not in str(body)
    assert body["online"]==2 and "2 / " in page.locator("#online").text_content()
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    return body["waterfront"]


def encounter(page,name):
    card=page.locator("#coast .routeCover")
    card.scroll_into_view_if_needed()
    card.locator("img").evaluate("e=>e.decode()")
    assert card.locator(".goldText").evaluate("e=>e.getBoundingClientRect().y>0 && e.getBoundingClientRect().bottom<innerHeight")
    shot(page,name)


def journey(lab,site,page):
    errors=[]
    page.on("pageerror",lambda e:errors.append(type(e).__name__))
    with lab.run():
        loaded(lab)
        site.ready()
        page.goto(f"http://127.0.0.1:{site.port}/#tides")
        visible(page,"#coast .details h2","引潮栈桥")
        visible(page,"#coast .routeCover .goldText","航灯 0 / 3")
        stamp=page.evaluate("performance.timeOrigin")
        p,v=t.enter(lab)
        q,w=t.enter(lab,"QdOther",2)

        def delivery():
            visible(page,"#coast .materials b","4 / 4 份")
            visible(page,"#coast .materials b","1 / 1 份")
            visible(page,"#coast .ballots .red","1 票")
            a=check(site,page)
            assert a["built"]==0 and a["red"]==1 and a["blue"]==0
            assert sorted(x["delivered"] for x in a["lots"][0]["materials"])==[0,1,4]
            shot(page,"pier-partial")
            print("PASS ordinary owner delivered five, real website sees one ballot, four wood and one light",flush=True)

        build(lab,p,v,q,w,delivery)
        visible(page,"#coast .details h2","潮色渡市")
        visible(page,"#coast .routeCover .goldText","灯已齐")
        a=check(site,page)
        assert a["built"]==1 and a["hunt"]["lights"]==3 and a["hunt"]["rations"]==2
        assert all(it["delivered"]==it["need"] for it in a["lots"][0]["materials"])
        assert all(it["delivered"]==0 for it in a["lots"][1]["materials"])
        before=battle(lab,p,v,q,w)
        hit=f"{before['health']} / {before['maximum']}"
        visible(page,"#coast .routeCover .goldText",hit)
        assert check(site,page)["hunt"]["health"]==before["health"]
        assert page.locator("#coast .routeCover progress").evaluate("p=>p.value") == before["health"]
        encounter(page,"reef-dormant")
        print("PASS web phase and vote, all lights and supplies, health",hit,flush=True)
        depart(lab,q,1)
        depart(lab,p,0)
    visible(page,"#coast .offline","还没收到城中近况")
    site.get("world",503)
    assert page.locator("#coast .routeCover,#coast .materials,#coast .ballots").count()==0
    assert hit not in page.locator("#coast").text_content()
    print("PASS 503 and no stale material counts, vote or health while offline",flush=True)
    with lab.run():
        loaded(lab)
        visible(page,"#coast .routeCover .goldText",hit)
        assert site.get("world")["online"]==0
        resume(lab,before)
        visible(page,"#coast .routeCover .goldText","这一潮已经平息")
        assert page.locator("#coast .routeCover progress").count()==0
        town=site.get("world")["waterfront"]
        assert town["hunt"]["quiet"] and town["hunt"]["health"]==0 and town["built"]==1
        assert page.evaluate("performance.timeOrigin")==stamp
        assert not errors,errors
        encounter(page,"reef-settled")
        print("PASS one open website lost live board at shutdown, recovered shared progress and witnessed completion",flush=True)
    t.clean(lab)


def main():
    os.environ["QIDENG_TEST_TIDELINE"]="1"
    lab,_=fixture(yard.base.options())
    print("TIDE PORTAL LAB",lab.home.name,flush=True)
    site=Site(lab.home,True)
    try:
        with sync_playwright() as pw:
            browser=chromium(pw)
            try:
                page=browser.new_page(viewport={"width":1240,"height":930},locale="zh-CN")
                page.set_default_timeout(10_000)
                journey(lab,site,page)
            finally:
                browser.close()
    finally:
        site.close()
        yard.base.assert_clean(lab)


if __name__=="__main__":main()

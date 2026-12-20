"""Fresh disposable views, no logged-in browser state. Never sign up, submit a form or send game actions."""
import argparse, subprocess
from pathlib import Path
import hashlib
from browser import chromium,shot,sync_playwright

def route(page,target):
    page.evaluate("(hash) => { location.hash=hash }",target)
    page.locator("#"+target).wait_for(state="visible")
    page.wait_for_timeout(140)
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    assert page.locator("#top").bounding_box()["y"]==0

def scenes(site,online):
    with sync_playwright() as pw:
        b=chromium(pw)
        for w,h in ((1440,960),(1024,768),(768,951),(390,844),(320,663)):
            page=b.new_page(viewport=dict(width=w,height=h),locale="zh-CN")
            # Exercise both branches without touching the tester's clipboard.
            page.add_init_script("""Object.defineProperty(navigator, 'clipboard', { value: {
                async writeText(text){if(window.denyCopy)throw Error('clipboard unavailable');window.phrase=text}
            }})""")
            errors=[]
            page.on("pageerror",lambda e:errors.append(type(e).__name__))
            page.set_default_timeout(16000 if online else 4800)
            page.goto(site+"/",wait_until="domcontentloaded")
            page.locator(".friend").first.wait_for(state="attached")
            assert page.locator("#online").inner_text().endswith("人在线")
            assert page.locator(".address").first.inner_text()=="micro.kangqiang.site:25633"
            pack_name="qideng-26.3-1.1.0.mrpack"
            expected=(Path(__file__).resolve().parents[1]/"public"/pack_name).read_bytes()
            def check_download(section):
                link=page.locator("#"+section+' a[download][href$=".mrpack"]')
                assert link.is_visible() and link.get_attribute("href")=="/qideng/"+pack_name
                with page.expect_download() as event:
                    link.click()
                download=event.value
                assert download.suggested_filename==pack_name
                assert download.path().read_bytes()==expected
                assert hashlib.sha256(expected).hexdigest()=="46065a732074ab941b5d2fa78e150e70fb54e0de93eb944b525e9c8985906f62"
            check_download("home")
            for img in ("veranda","dusk","roses"):
                assert img in page.locator("#scene").get_attribute("src")
                if img=="veranda":
                    page.locator("#scene").evaluate("e=>e.decode()")
                    shot(page,"front-"+str(w))
                page.locator("#next").click()
            route(page,"tides")
            assert page.locator("#coast .ladder button").count()==5
            for k in (4,2,0):
                btn=page.locator(".ladder button").nth(k)
                name=btn.locator("b").inner_text()
                btn.click()
                assert page.locator(".details h2").inner_text()==name
                assert page.locator(".materials li").count()==3
            shot(page,"projects-"+str(w))
            route(page,"people")
            assert page.locator(".person").count()==40
            page.get_by_role("button",name="浮空岛",exact=True).click()
            assert page.locator(".person").count()==6
            page.get_by_role("button",name="全部",exact=True).click()
            page.locator("#search").fill("蜂蜜瓶")
            page.locator(".person").filter(has_text="木槿").click()
            assert page.locator("dialog .line").count()>0
            ask=page.locator("dialog .ask")
            ask.click()
            assert page.evaluate("window.phrase")=="木槿在哪？"
            assert "已复制" in page.locator(".askRow [role=status]").inner_text()
            assert page.locator("#reader").evaluate("e=>e.scrollWidth<=e.clientWidth")
            shot(page,"question-"+str(w))
            page.evaluate("window.denyCopy=true")
            ask.click()
            assert page.evaluate("getSelection().toString()")=="木槿在哪？"
            assert "长按" in page.locator(".askRow [role=status]").inner_text()
            page.keyboard.press("Escape")
            page.locator("#search").fill("")
            page.evaluate("scrollTo(0,0)")
            page.locator(".person img").first.evaluate("e=>e.decode()")
            shot(page,"directory-"+str(w))
            route(page,"trails")
            assert page.locator(".floors b").count()==15 and page.locator(".ruins details").count()==15
            page.locator(".ruins summary").first.click()
            assert page.locator(".ruins ol").first.is_visible()
            route(page,"art")
            page.locator("#works .empty,#works .exhibit").first.wait_for()
            page.get_by_role("button",name="日记与书",exact=True).click()
            page.locator("#works .empty,#works .exhibit").first.wait_for()
            route(page,"play")
            assert len(page.locator("#play a").all())>=6
            shot(page,"join-"+str(w))
            check_download("play")
            for i,(name,key) in enumerate((("入城","lesson"),("找人","lights"),("安家","sakura"),("换装","local"))):
                tab=page.get_by_role("tab",name=name,exact=True)
                tab.click()
                assert tab.get_attribute("aria-selected")=="true"
                panel=page.get_by_role("tabpanel")
                assert panel.count()==1 and panel.get_attribute("id")==tab.get_attribute("aria-controls")
                img=panel.locator("img")
                img.scroll_into_view_if_needed()
                img.evaluate("el=>el.decode()")
                assert img.evaluate("el=>el.naturalWidth")==1100
                assert img.get_attribute("src")==panel.locator("a").first.get_attribute("href")=="/qideng/guide/"+key+".png"
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
                if i==3:assert "33 套" in panel.inner_text() and "大酒狐" in panel.inner_text()
                page.locator(".firstDay").evaluate("el=>el.scrollIntoView({block:'center'})")
                shot(page,key+"-"+str(w))
            page.locator("#seeLook").focus()
            for key,target in (("ArrowRight","seeGift"),("ArrowLeft","seeLook"),("Home","seeGift"),("End","seeLook")):
                page.keyboard.press(key)
                assert page.evaluate("document.activeElement.id")==target
                assert page.locator("button[role=tab][aria-selected=true]").count()==1
            print("PASS four guide panels, arrow keys and copy/refused copy",w,flush=True)
            page.locator(".passInfo summary").click()
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            page.evaluate("scrollTo(0,0)")
            if w<960:page.locator("#menu").click()
            page.locator("#topnav").get_by_text("首页",exact=True).click()
            page.locator("#home").wait_for()
            assert not errors,errors
            print("PASS six pages",w,h,flush=True)
            page.close()
        if online:
            p=b.new_page(viewport={"width":1280,"height":820},locale="zh-CN")
            p.set_default_timeout(20000)
            p.goto(site+"/#account",wait_until="domcontentloaded")
            p.wait_for_url("**/station#account")
            p.get_by_role("button",name="登录网站账号",exact=True).wait_for()
            assert p.locator(".brand").first.get_attribute("href")=="#home"
            p.locator(".brand").first.click()
            p.wait_for_url(site+"/")
            p.locator("#home").wait_for()
            assert p.locator("h1").first.inner_text()=="栖灯云城"
            print("PASS old anonymous account entry and return to new home",flush=True)
            p.close()
        b.close()

if __name__=="__main__":
    a=argparse.ArgumentParser()
    target=a.add_mutually_exclusive_group(required=True)
    target.add_argument("--board",type=Path)
    target.add_argument("--live",action="store_true")
    args=a.parse_args()
    if args.live:
        scenes("https://mc.kangqiang.site",True)
    else:
        run=subprocess.Popen(["node",str(Path(__file__).with_name("preview.mjs")),str(args.board.resolve(strict=True))],
                             stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
        try:
            port=int(run.stdout.readline().split()[-1])
            scenes("http://127.0.0.1:"+str(port),False)
        finally:
            run.stdin.close()
            run.wait(timeout=5)

"""Disposable Edge/Chromium contexts only. No cookies or settings from a real browser."""
import os
from pathlib import Path
from contextlib import contextmanager
import time
from playwright.sync_api import sync_playwright

def chromium(pw):
    browser=os.environ.get("QIDENG_TEST_BROWSER",r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
    return pw.chromium.launch(executable_path=browser if Path(browser).exists() else None,headless=True)

def shot(page,name):
    if folder:=os.environ.get("QIDENG_TEST_PICTURES"):
        page.screenshot(path=Path(folder)/(name+".png"))

def loaded(page):
    img=page.locator("#pages .print")
    img.wait_for(state="visible")
    img.scroll_into_view_if_needed()
    until=time.monotonic()+5
    while time.monotonic()<until:
        if img.evaluate("e=>e.naturalWidth") == 768:return
        page.wait_for_timeout(60)
    raise AssertionError("missing consented photograph")

def review(port,state):
    assert state=="illustrated"
    with sync_playwright() as pw:
        browser=chromium(pw)
        errors=[]
        for width,height in [(1440,960),(390,844)]:
            page=browser.new_page(viewport={"width":width,"height":height},locale="zh-CN")
            page.on("pageerror",lambda e:errors.append(type(e).__name__))
            page.set_default_timeout(4700)
            page.goto(f"http://127.0.0.1:{port}/#art")
            page.get_by_role("button",name="留影与绘画",exact=True).wait_for()
            page.locator(".exhibit").filter(has_text="池水无声").click()
            loaded(page)
            assert "字句只在我身边" in page.locator("#pages").text_content()
            assert "QdOther" not in page.locator("body").inner_text()
            page.keyboard.press("Escape")
            page.get_by_role("button",name="日记与书",exact=True).click()
            page.locator(".exhibit").filter(has_text="风在山中").click()
            loaded(page)
            assert "封存-春天" in page.locator("#reader").text_content()
            assert "晴天开卷" not in page.locator("body").inner_text()
            shot(page,"book-"+str(width))
            page.get_by_role("button",name="关闭",exact=True).click()
            if width<900:page.locator("#menu").click()
            page.get_by_role("navigation").get_by_text("城中百业").click()
            page.locator("button.person").nth(39).wait_for(state="attached")
            page.locator("#search").fill("蜂蜜瓶")
            page.locator(".person").filter(has_text="木槿").click()
            assert "玻璃瓶" in page.locator("#reader").inner_text()
            shot(page,"visitor-"+str(width))
            page.keyboard.press("Escape")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            page.close()
        browser.close()
        assert not errors,errors
        print("PASS real 768 picture, linked diary and captions only after website publication, catalogue and mobile",flush=True)

@contextmanager
def witness_recall(port):
    """Keep real readers open while the ordinary in-game owner takes down the illustration."""
    with sync_playwright() as pw:
        browser=chromium(pw)
        try:
            readers=[]
            errors=[]
            for width,title,caption in ((1440,"池水无声","字句只在我身边"),(390,"风在山中","封存-春天")):
                page=browser.new_page(viewport={"width":width,"height":888},locale="zh-CN")
                page.on("pageerror",lambda e:errors.append(type(e).__name__))
                page.set_default_timeout(8000)
                page.goto(f"http://127.0.0.1:{port}/#art")
                if width<900:page.get_by_role("button",name="日记与书",exact=True).click()
                page.locator(".exhibit").filter(has_text=title).click()
                loaded(page)
                assert caption in page.locator("#pages").inner_text()
                assert page.evaluate("document.visibilityState==='visible'")
                readers.append((page,title,caption))
            def verify():
                # No refresh or simulated timer. Check the same two open documents after the real withdrawal.
                deadline=time.monotonic()+23
                for page,title,caption in readers:
                    def remaining():return max(1,int(1000*(deadline-time.monotonic())))
                    page.locator("#reader[open] #subject").filter(has_text="暂时无法阅读").wait_for(timeout=remaining())
                    page.locator("#works .empty").wait_for(state="attached",timeout=remaining())
                    assert page.locator("#pages img, #works img, #works .exhibit").count()==0
                    dom=page.locator("body").text_content()
                    assert all(s not in dom for s in (title,caption))
                assert not errors,errors
                print("PASS already open photo and illustrated diary cleared without manual refresh",flush=True)
            yield verify
        finally:
            browser.close()

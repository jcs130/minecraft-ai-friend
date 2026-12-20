"""Headless local rendering test. Only opens a freshly generated file and an empty profile."""
import argparse
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from lookbook import make

CHECK=r"""
(async()=>{
  const ok=(x,where)=>{if(!x)throw Error(where)};
  state(false);
  await Promise.all(records.map(imageOf));
  model.style.width='185px';model.style.height='240px';resize();
  ok(records.length===49&&$('list').children.length===49,'list');
  let poses=0;
  for(const actor of records){
    await select(actor);
    ok($('name').textContent===actor.name&&ready,'identity');
    ok($('cmd').textContent===actor.cmd,'command');
    ok($('familiar').hidden===(actor.n>40),'friend visibility');
    for(const p of Object.keys(actor.poses)){
      yaw=poses%2===1?Math.PI+.34:-.25;
      position(p);poses++;
      let painted=0,top=Infinity,bottom=0;
      for(let n=3;n<frame.data.length;n+=4)if(frame.data[n]){
        painted++;const y=Math.floor(n/4/frame.width);top=Math.min(top,y);bottom=Math.max(bottom,y)
      }
      ok(painted>frame.width*frame.height*.075&&top>0&&bottom<frame.height-1,'visible '+actor.id+' '+p);
    }
  }
  ok(poses===196,'poses');
  for(const [i,n] of [49,9,9,9,7,6,6,3].entries()){
    $('areas').children[i].click();ok(matches.length===n,'district '+i)
  }
  $('areas').children[0].click();
  $('find').value='茶饮';$('find').dispatchEvent(new Event('input'));
  ok(current.id==='suli'&&matches.length===1,'search');
  $('familiar').click();ok(current.id==='mia'&&area==='浮空岛','contact');
  $('prev').click();ok(current.id==='vera','prev');
  $('next').click();ok(current.id==='mia','next');
  $('find').value='不存在的职业';$('find').dispatchEvent(new Event('input'));
  ok(!matches.length&&$('list').querySelector('.empty'),'no match');
  $('list').querySelector('button').click();ok(matches.length===49,'clear');
  $('reset').click();ok(yaw===0,'reset');
  model.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));ok(yaw>0,'turn');
  ok(!performance.getEntriesByType('resource').some(e=>/^https?:/.test(e.name)),'external request');
  return 'QIDENG_TEST_PASS';
})().catch(e=>'QIDENG_TEST_FAIL '+e.message).then(result=>{
  console.log(result);document.body.replaceChildren(document.createTextNode(result));
});
"""


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--browser",type=Path,required=True,help="Chromium-compatible executable with headless mode")
    browser=parser.parse_args().browser.resolve(strict=True)
    page=make().decode("utf8")
    assert page==make().decode("utf8") and page.count("</body>")==1
    assert 'connect-src \'none\'' in page
    with tempfile.TemporaryDirectory(prefix="qideng-gallery-",ignore_cleanup_errors=True) as directory:
        root=Path(directory)
        file=root/"test.html"
        file.write_text(page.replace("</body>","<script>"+CHECK+"</script></body>"),"utf8")
        log=root/"result.log"
        args=[browser,"--headless","--disable-gpu","--no-first-run","--disable-background-networking",
            "--disable-sync","--disable-extensions","--no-default-browser-check","--user-data-dir="+str(root/"profile"),
            "--virtual-time-budget=9000","--enable-logging","--log-file="+str(log),
            "--screenshot="+str(root/"test.png"),file.as_uri()]
        subprocess.run(args,cwd=root,capture_output=True,check=True,timeout=90)
        # On Windows a Chromium launcher can return before its headless worker flushes.
        limit=time.monotonic()+30
        result=""
        while time.monotonic()<limit:
            if log.exists():
                text=log.read_text("utf8",errors="replace")
                result=next((row.split("QIDENG_TEST_",1)[1] for row in text.splitlines() if "QIDENG_TEST_" in row),"")
                if result and (root/"test.png").exists(): break
            time.sleep(.15)
        if not result.startswith("PASS"):
            raise AssertionError(result.split('"')[0][:64] if result else "rendering did not finish")
    print("PASS deterministic offline HTML, 49 looks, 196 poses, 8 filters, contact, navigation and rotation")


if __name__=="__main__":
    main()

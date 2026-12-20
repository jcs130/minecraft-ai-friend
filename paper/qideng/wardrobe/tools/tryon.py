"""Capture the project's model renderer at fixed yaw for the native Paper boutique."""
import argparse
import base64
import re
from pathlib import Path
import subprocess
import sys
import time
import tempfile

HERE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HERE))
from lookbook import make
from models import LOOKS,PARTNERS

JS=r"""
(async()=>{
  state(false);
  await Promise.all(records.map(imageOf));
  model.style.cssText="width:112px!important;height:176px!important;min-width:0;min-height:0";
  resize();
  let images=[];
  for(const actor of records.filter(a=>["jade","dusk","maple"].includes(a.id)||a.id.startsWith("buddy"))){
    if(!actor.cmd&&!actor.id.startsWith('buddy'))continue;
    await select(actor);
    for(const [label,angle] of [['front',-.38],['back',Math.PI+.43]]){
      yaw=angle;
      position("idle");
      images.push("QDWORD_"+actor.id+"_"+label+"_"+model.toDataURL().split(',')[1]+";");
    }
  }
  for(const row of images)console.log(row);
  const out=document.createElement("pre");out.textContent=images.join("\n");
  document.body.replaceChildren(out);
})().catch(e=>{console.log("QERROR "+e.message)});
"""


def compile_models(browser):
    art=HERE.parent/'society'/'companion'
    art.mkdir(exist_ok=True)
    page=make().decode('utf8')
    js=JS
    page=page.replace('</body>','<script>'+js+'</script></body>')
    with tempfile.TemporaryDirectory(prefix='qd-atelier-',ignore_cleanup_errors=True) as tmp:
        root=Path(tmp)
        f=root/'local.html'
        f.write_text(page,'utf-8')
        log=root/'render.log'
        subprocess.run([browser,'--headless','--disable-gpu','--no-first-run','--force-device-scale-factor=1',
            '--disable-background-networking','--disable-extensions','--disable-sync','--no-default-browser-check',
            '--user-data-dir='+str(root/'profile'),'--virtual-time-budget=8000','--enable-logging',
            '--log-file='+str(log),'--screenshot='+str(root/'complete.png'),f.as_uri()],
            cwd=tmp,capture_output=True,check=True,timeout=60)
        for _ in range(170):
            rows=log.read_bytes() if log.exists() else b''
            if b'QERROR ' in rows:raise RuntimeError(rows.split(b'QERROR ')[1][:100])
            if (root/'complete.png').exists() and rows.count(b'QDWORD_')>=18:break
            time.sleep(.15)
        files={key.decode()+'_'+side.decode():base64.b64decode(raw) for key,side,raw in
               re.findall(rb'QDWORD_([a-z0-9]+)_(front|back)_([A-Za-z0-9+=/]+);',rows)}
        expected={key+'_'+side for key in (*LOOKS,*PARTNERS) for side in ('front','back')}
        assert files.keys()==expected,(len(rows),files.keys())
        for k,raw in files.items():
            assert int.from_bytes(raw[16:20],'big')==112 and int.from_bytes(raw[20:24],'big')==176
            (art/(k+'.png')).write_bytes(raw)
        print('PASS 18 native clothing cards from renderer',len(set(files.values())))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--browser',type=Path,required=True)
    compile_models(p.parse_args().browser.resolve(strict=True))

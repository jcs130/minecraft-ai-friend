"""Real local SVC speech -> nearby captions and an owner-only route. Two synthetic clients."""
import base64
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time

from directions import Watch
from speech import tea,test,yard


def run(args,folder,home):
    pcm=tea.offline(home,"tts",b"mia "+base64.b64encode("请问，码头药师在哪里？".encode()))
    words=base64.b64decode(tea.offline(home,"asr",pcm),validate=True).decode()
    assert re.search("码头[药钥]师",words), "unexpected synthetic fixture"
    lab,udp=test.prepare(args,local=False)
    print("SPOKEN GUIDE LAB",lab.home.name,flush=True)
    plugins=lab.home/"plugins"
    (plugins/"QidengVoice/config.yml").unlink()
    props=["tts.cast=qiandeng"]
    for mode in ("asr","tts"):
        props.extend((f"{mode}.python={tea.runtime(home,mode).as_posix()}",f"{mode}.home={(home/mode).as_posix()}"))
    cfg=plugins/"QidengSkyVoice/local.properties"
    cfg.parent.mkdir()
    cfg.write_text("\n".join(props)+"\n","utf8")
    cp=tea.compile_peer(folder,plugins/yard.base.voice.SVC_NAME,args.cache)
    try:
        with lab.run():
            yard.base.voice.check_udp(lab.proc.pid,udp)
            owner,_=test.enter(lab)
            observer,_=test.enter(lab,"QdOther",2)
            mine,other=Watch(owner),Watch(observer)
            test._move(lab,".5 71 .5 180 0")
            yard.send(lab,"tp QdOther .5 71 6.5","Teleported QdOther")
            other.wait(lambda f:f.get("kind")=="resident",22)
            body=test._single(lab,"qd_resident_r01")
            cmd=[tea.build.jdk("java"),"-XX:ActiveProcessorCount=2","-Xmx192m","-cp",cp,"TeaPeer",str(udp),str(body)]
            with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,cwd=folder) as peer:
                def send(data):
                    peer.stdin.write(data+b"\n")
                    peer.stdin.flush()
                try:
                    send(tea.request_session(owner,udp))
                    assert peer.stdout.readline().strip()==b"CONNECTED"
                    tea.payload(owner,"voicechat:update_state",b"\0")
                    time.sleep(1.6)
                    yard.send(lab,"qdvoice status","submitted=0 .*capture=true")
                    mine.reset()
                    other.reset()
                    send(b"guide "+pcm)
                    sent=peer.stdout.readline().strip()
                    assert re.fullmatch(rb"SENT frames=[1-9]\d*",sent)
                    caption=re.compile(r"QdCity：.*码头[药钥]师")
                    owner.wait(caption,23)
                    observer.wait(caption,7)
                    view=mine.wait(lambda f:f.get("kind")=="resident" and f.get("title")=="找木槿")
                    assert view["role"]=="r01"
                    time.sleep(1.4)
                    assert not any(f.get("title")=="找木槿" for f in list(other.events))
                    # submitted counts audible replies. A private route must not echo through TTS.
                    yard.send(lab,"qdvoice status","active=0 submitted=0 .*failed=0")
                    send(b"stop")
                    assert peer.wait(7)==0
                    print("PASS SVC",sent.decode(),"captions=2 named guides=1 no companion echo",flush=True)
                finally:
                    if peer.poll() is None:
                        peer.kill()
            yard.detach(lab,observer,owner)
        test.clean(lab,("码头药师在哪里","码头钥师在哪里"))
    finally:
        yard.base.assert_clean(lab)


if __name__=="__main__":
    if not __debug__:
        raise RuntimeError("Tests require assertions enabled")
    args=yard.base.options()
    home=Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
        run(args,Path(tmp),home)

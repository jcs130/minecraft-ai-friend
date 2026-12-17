"""Verify the first reviewed greeting through actual per-entity voice chat."""
from companion_garden import *
import argparse,os,shutil,tempfile
import partner_views
from voice_partner import speak,tea,_single,base

def run(args):
    home=Path(os.environ["QIDENG_LOCAL_SPEECH"]).resolve(strict=True)
    # A full installation starts with the owner-provided model. The four standalone
    # designs start with a different character. Test the actual selected artifact.
    first=args.role_cards.read_text("utf8").splitlines()[0].split("\t")
    titles={r[0]:r[1] for r in (line.split("\t") for line in
        (args.art_directory/"manifest.tsv").read_text("utf8").splitlines())}
    title,alias,words=titles[first[0]],first[1],first[8]
    lab,udp=partner_views.prepare(args)
    plugins=lab.home/"plugins"
    cfg=plugins/"QidengSkyVoice/local.properties"
    cfg.parent.mkdir()
    paths=["tts.cast=qiandeng"]
    for mode in ("asr","tts"):
        paths.extend([f"{mode}.python={tea.runtime(home,mode).as_posix()}",f"{mode}.home={(home/mode).as_posix()}"])
    cfg.write_text("\n".join(paths)+"\n","utf8")
    (cfg.parent/"partner.properties").write_text("backend=cormy\n","ascii")
    bank=args.greetings.resolve(strict=True)
    dest=cfg.parent/"greetings"
    dest.mkdir()
    import re
    for f in bank.iterdir():
        if re.fullmatch("manifest[.]tsv|[0-9a-f]{64}[.]wav",f.name):
            shutil.copyfile(f,dest/f.name)
    try:
        with tempfile.TemporaryDirectory(dir=args.cache) as tmp:
            cp=tea.compile_peer(Path(tmp),plugins/base.voice.SVC_NAME,args.cache)
            with lab.run():
                base.voice.check_udp(lab.proc.pid,udp)
                p,v=t.enter(lab)
                time.sleep(2)
                old=_single(lab,"qd_private_companion")
                slots=pick(v,ask(v,"伙伴","我的伙伴"),"预设伙伴","模型与人设")
                page=pick(v,slots,title,"立体试衣间")
                pick(v,page,"整套采用","行装与名字")
                time.sleep(1.9)
                speaker=_single(lab,"qd_private_companion")
                assert speaker!=old
                p.say(alias+"，你好")
                p.wait(words)
                base.test(lab,"qdvoice status","active=0 submitted=0 .*failed=0 .*capture=false")
                base.test(lab,"skyvoice","partner=cormy matched=71 rendered=0 cached=0 fallback=0 errors=0 greetings=14")
                time.sleep(2)
                speak(lab,p,cp,udp,speaker,home,None,(alias,words))
                depart(lab,p,0)
            t.clean(lab)
    finally:yard.base.assert_clean(lab)

if __name__=="__main__":
    cli=argparse.ArgumentParser()
    for opt in ("--art-directory","--role-cards","--cache","--greetings"):cli.add_argument(opt,type=Path,required=True)
    cli.add_argument("--accept-eula",action="store_true",required=True)
    args=cli.parse_args();args.cache=args.cache.resolve(strict=True)
    run(args)

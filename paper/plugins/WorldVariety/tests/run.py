from pathlib import Path
import argparse, tempfile, subprocess, os


def run(jdk, af, wv, classpath, replay):
    with tempfile.TemporaryDirectory(prefix="encounter-tests-") as name:
        base = Path(name)
        cp = os.pathsep.join([str(af.resolve()), str(wv.resolve()), classpath])
        sources=[]
        for f in sorted(Path(__file__).parent.glob("*.java.in")):
            dest = base / f.stem
            dest.write_bytes(f.read_bytes())
            sources.append(dest.as_posix())

        def command(binary, *args):
            f = base / (binary+".args")
            f.write_text("\n".join('"'+x.replace('\\','/')+'"' for x in args),encoding='utf8')
            subprocess.run([str(jdk.resolve()/'bin'/binary), '@'+str(f)],check=True,cwd=base)

        command('javac','-proc:none','-encoding','UTF-8','-cp',cp,'-d',base.as_posix(),*sources)
        for main, args in [('worldvariety.TimingTest',[]),('agentfriend.EncounterRegionsTest',[replay.resolve().as_posix()] if replay else [])]:
            command('java','-cp',base.as_posix()+os.pathsep+cp,'org.afuhome.'+main,*args)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    for n in ['jdk','agentfriend','worldvariety','javac-args','replay']:
        parser.add_argument('--'+n, type=Path,required=n!='replay')
    args=parser.parse_args()
    cp=args.javac_args.read_text(encoding='utf8').splitlines()
    run(args.jdk,args.agentfriend,args.worldvariety,cp[cp.index('"-cp"')+1].strip('"'),args.replay)

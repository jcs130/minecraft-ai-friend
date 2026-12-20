"""Compile the local regression harness against the same production album class and sqlite-jdbc."""
from pathlib import Path
import tempfile,subprocess,argparse,os

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,required=True)
    args=p.parse_args()
    home=Path(os.environ["JAVA_HOME"])/"bin"
    lib=args.cache/"libraries"
    here=Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="album-") as d:
        cp=os.pathsep.join(map(str,[here.parent/"build/qideng-guild.jar",*(
            next((lib/root).rglob("*.jar")) for root in ("org/xerial/sqlite-jdbc","com/google/code/gson/gson","org/slf4j/slf4j-api")),d]))
        subprocess.run([home/"javac","-encoding","UTF-8","-classpath",cp,"-proc:none","-d",d,here/"AlbumPrivacy.java"],check=True)
        subprocess.run([home/"java","--enable-native-access=ALL-UNNAMED","-cp",cp,"city.qideng.guild.AlbumPrivacy",
                        Path(d)/"unittest.sqlite"],check=True)

if __name__=="__main__":main()

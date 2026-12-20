"""Run the aggregate exercise on a fresh SQLite file. Optional staging accepts only a stopped local lab."""
import tempfile,argparse,os,subprocess
from pathlib import Path

def tools(cache,tmp):
    home=Path(os.environ["JAVA_HOME"])/"bin"
    lib=cache/"libraries"
    here=Path(__file__).resolve().parent
    cp=os.pathsep.join(map(str,[here.parent/"build/qideng-guild.jar",*(
        next((lib/root).rglob("*.jar")) for root in ("org/xerial/sqlite-jdbc","com/google/code/gson/gson",
            "org/slf4j/slf4j-api","io/papermc/paper/paper-api")),tmp]))
    subprocess.run([home/"javac","-encoding","UTF-8","-classpath",cp,"-proc:none","-d",tmp,
                    here/"HarborCases.java",here/"Chart.java"],check=True)
    def java(name,*args,output=None):
        subprocess.run([home/"java","--enable-native-access=ALL-UNNAMED","-cp",cp,"city.qideng.guild."+name,*args],
            check=True,stdout=output)
    return java

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--cache",type=Path,required=True)
    args=p.parse_args()
    with tempfile.TemporaryDirectory(prefix="harbor-") as d:
        java=tools(args.cache,d)
        java("Chart")
        java("HarborCases",Path(d)/"local.db")

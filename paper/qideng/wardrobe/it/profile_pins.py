"""An outfit with a similar name is not the reviewed character. No need for any game assets here."""
import hashlib
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from presets import bind

def run(root):
    original=hashlib.sha256(b"reviewed").hexdigest()
    second=hashlib.sha256(b"lookalike").hexdigest()
    for key,data in [(original,b"reviewed"),(second,b"lookalike")]:
        (root/(key+".bin")).write_bytes(data)
    manifest=root/"manifest.tsv"
    cards=root/"fixture.tsv"
    target=root/"model-roles.tsv"
    def row(title,sha):
        return f"{title}\t小灯\tKIND\ts04_1\t2\t花匠\t买种子\t5\t你好\t早啊\t花园\t开花了\t{sha}\n"
    metadata=row("花匠",original)
    def attempt(key,title,rows,accept=False):
        cards.write_text("header\n"+rows,encoding="utf8")
        manifest.write_text(f"{key}\t{title}\t女\ttest\n",encoding="utf8")
        try:
            bind(root,target,cards=cards)
        except ValueError:
            assert not accept and not target.exists()
            return
        assert accept
        assert target.read_text("utf8").strip().split("\t")==[original]+rows.strip().split("\t")[1:-1]
    attempt(second,"花匠",metadata)
    attempt(original,"药师",metadata)
    attempt(original,"花匠",metadata+row("药师",original))
    attempt(original,"花匠",metadata+row("花匠",second))
    attempt(original,"花匠",metadata.replace(original,""))
    attempt(original,"花匠",metadata,True)
    print("PASS reviewed profile, rejected same-name substitution, relabel, duplicate hash/title and unpinned profile")

if __name__=="__main__":
    with TemporaryDirectory() as folder:
        run(Path(folder))

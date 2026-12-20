"""Package reviewed, synthetic-account screenshots for offline use, without resampling or network access."""
import base64
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
SHOTS=HERE.parent/"reports/qd21"
VIEWS="book tour arrival home guide deed sakura bamboo pine field evening inside".split()

def generate(path):
    html=(HERE/"guide.html").read_text("utf-8")
    if set(VIEWS)!={f.stem for f in SHOTS.glob("*.png")}:
        raise ValueError("review the screenshot set")
    images=[]
    for label in VIEWS:
        src=SHOTS/(label+".png")
        data=src.read_bytes()
        if src.is_symlink() or not data.startswith(bytes.fromhex("89504e470d0a1a0a0000000d494844520000044c000002a8")):
            raise ValueError(label)
        images.append('<img hidden id="'+label+'" width="1100" height="680" alt="" src="data:image/png;base64,'+
                      base64.b64encode(data).decode("ascii")+'">')
    assert html.count("<!-- SCENES -->")==1 and "https://" not in html and "http://" not in html
    page=html.replace("<!-- SCENES -->","\n".join(images)).encode()
    path.write_bytes(page)

if __name__=="__main__":
    generate(Path(sys.argv[1]))

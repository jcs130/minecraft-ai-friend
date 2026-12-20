"""Deterministic, public-only deployment archive. All images have explicit sources."""
import argparse,hashlib,zipfile
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=HERE.parent
PORTRAITS=("allen armor barton cleric flag fletch linxi mia sheep smith suli vera ward".split()
          +[f"r{i:02d}" for i in range(1,13)]+[f"s{i}{j}" for i in range(3) for j in range(5)])
PUBLIC="home.html home.css home.mjs lantern.svg station.mjs veranda.png dusk.png roses.png qideng-26.3-1.0.0.mrpack qideng-26.3-1.1.0.mrpack qideng-closet-1.1.0.jar".split()
DOWNLOADS={
    "qideng-26.3-1.0.0.mrpack":"d982ad013a4532428aef0a1a15243f4246f9ea1080b31833d35a745ae9902637",
    "qideng-26.3-1.1.0.mrpack":"46065a732074ab941b5d2fa78e150e70fb54e0de93eb944b525e9c8985906f62",
    "qideng-closet-1.1.0.jar":"30a792340b7e7d5f98b841ea6c37da4eba337902a2e990753153bd1a38fe5558",
}
GUIDE=["reports/qd28/lesson.png","reports/qd28/lights.png","reports/qd21/sakura.png","reports/qd27/local.png"]
APP="package.json package-lock.json project.mjs server.mjs bridge.mjs README.md deploy/link.inc deploy/site.inc".split()
ARCHIVE="qideng-portal-26.3-main.1.zip"

def parts():
    assert len(set(PORTRAITS))==40
    for name in ["portal/"+s for s in APP]+["portal/public/"+s for s in PUBLIC]+[
            "society/portraits/"+s+".png" for s in PORTRAITS]+GUIDE+["LICENSE"]:
        source=(ROOT.parents[1]/"LICENSE") if name=="LICENSE" else ROOT/name
        if source.is_symlink() or source.stat().st_size>(9000000 if source.name in DOWNLOADS else 2000000):raise ValueError(name)
        data=source.read_bytes()
        if name.endswith(".png"):
            expected=(161,249) if "portraits" in name else (1100,680)
            if not data.startswith(b"\x89PNG\r\n\x1a\n") or tuple(int.from_bytes(data[i:i+4],"big") for i in (16,20))!=expected:
                raise ValueError((name,"dimensions"))
        elif source.name in DOWNLOADS:
            if hashlib.sha256(data).hexdigest()!=DOWNLOADS[source.name]:raise ValueError("unreviewed client archive")
        else:data=data.replace(b"\r\n",b"\n")
        yield name,data

def package(path):
    files=dict(parts())
    files["SHA256SUMS"]="".join(hashlib.sha256(v).hexdigest()+"  "+k+"\n" for k,v in sorted(files.items())).encode()
    with zipfile.ZipFile(path,"w",compression=zipfile.ZIP_STORED) as z:
        for name,data in sorted(files.items()):
            info=zipfile.ZipInfo(name)
            info.create_system=0
            info.external_attr=0o644<<16
            z.writestr(info,data)
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None and z.namelist()==sorted(files)
        assert all(z.read(name)==data for name,data in files.items())
    print(hashlib.sha256(path.read_bytes()).hexdigest(),path.name)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("output",type=Path)
    package(parser.parse_args().output)

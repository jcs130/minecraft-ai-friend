"""Seven original location and story banners. Separate optional font, no default glyphs or controls replaced."""
import json
from pathlib import Path
from struct import unpack


def resources():
    files={}
    providers=[]
    atlas=Path(__file__).with_name("stations")
    for i,name in enumerate(("alia","qiyue","ferry","chart","station","bell","lights")):
        for n in range(3):
            tile=f"{name}{n}.png"
            data=(atlas/tile).read_bytes()
            assert data[:8]==b"\x89PNG\r\n\x1a\n" and unpack(">II",data[16:24])==(192,192)
            files[f"assets/qideng/textures/stations/{tile}"]=data
            providers.append(dict(type="bitmap",file="qideng:stations/"+tile,ascent=7,height=96,
                                  chars=[chr(0xe600+i*3+n+(i>=2))]))
    assert len(set(files.values()))==21 and len({r["chars"][0] for r in providers})==21
    providers.append(dict(type="space",advances={chr(0xe606):-1}))
    files["assets/qideng/font/stations.json"]=json.dumps(dict(providers=providers),separators=(",",":")).encode()
    return files

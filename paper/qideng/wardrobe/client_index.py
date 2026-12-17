"""Build a table of IDs and legal texture names for the pinned client. No asset data."""
from __future__ import annotations
import hashlib
import json
from pathlib import PurePosixPath
import re

PREFIX = "assets/yes_steve_model/builtin/"
# UI labels used to distinguish repeated titles in the player's local installation.
LABELS = {
    "1_alex":"经典 · 纤臂", "2_steve":"经典 · 标准", "3_default_boy":"蓝红少年", "4_default_controllers":"动作示范",
    "01":"大正围裙", "02":"新春华裳", "04":"功夫套装", "06":"汉服", "07":"学院制服",
    "09":"星屑海螺", "10":"纸板", "11":"店员", "12":"小酒狐", "13":"大酒狐", "14":"桃色", "15":"K 螺诺亚",
    "16":"战术外套", "18":"樱花嫁衣", "19":"九尾", "20":"幸存者", "22":"精灵",
}

def index(archive, *, client=False):
    rows = []
    for filename in sorted(archive.namelist()):
        if not filename.startswith(PREFIX) or not filename.endswith("/ysm.json"):
            continue
        path = filename[len(PREFIX):-len("/ysm.json")]
        if not re.fullmatch(r"[a-z0-9_]+/[a-z0-9_]+", path):
            continue
        meta = json.loads(archive.read(filename).decode("utf-8-sig"))
        if meta.get("properties",{}).get("free") is not True:
            continue
        textures = [PurePosixPath(t if isinstance(t,str) else t["uv"]).stem
                    for t in meta["files"]["player"]["texture"]]
        if not textures or not all(re.fullmatch(r"[a-zA-Z0-9_.-]{1,48}",t) for t in textures):
            raise ValueError("unexpected texture id")
        digest = hashlib.sha256(("qideng/closet/1/"+path).encode("ascii")).hexdigest()
        family,name = path.split("/")
        key = name if family=="misc" else name[:2]
        sex = "通用" if key in ("4_default_controllers","10") else "男" if key in ("2_steve","3_default_boy") else "女"
        rows.append((digest,path) if client else (digest,LABELS[key],sex,",".join(textures)))
    if len(rows)!=21 or len({r[0][:15] for r in rows})!=len(rows):
        raise ValueError("different built-in catalog")
    # Optional, intact CC0 pack. It stays on the user's machine and is never a join-time transfer.
    sha = "831102311a4d476d89da6f55bcc3299e646ca999c3e54723cc30560084108641"
    rows.append((sha,"pack") if client else (sha,"雪鸢","女","xueyuan"))
    return "".join("\t".join(r)+"\n" for r in rows).encode("utf8")

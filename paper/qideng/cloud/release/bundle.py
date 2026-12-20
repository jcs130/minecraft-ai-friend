"""Assemble the tested Qideng plugin update. Never package runtime directories."""
from pathlib import Path
from hashlib import sha1, sha256
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from io import BytesIO
import re
import sys

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
MODULES=("access","agents","cloud","commons","core","frontier","growth","guild","residents","skyvoice","society","voice","wardrobe","workshop")
NAME="qideng-paper-26.3-qd31.zip"
PUBLISHED="qd29"
SKY="qideng-sky-26.3.zip"
GUIDE="qideng-lookbook-26.3.zip"
WORLD="cortico-world-qideng-0.1.6.tgz"


def manifest(files):
    return "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(files.items())).encode()


def verify_plugin(module,contents):
    """Reject an old local build before pairing plugins with new cross-plugin methods."""
    if module not in MODULES or contents.namelist().count("plugin.yml")!=1 or contents.testzip():
        raise ValueError(f"invalid plugin archive: {module}")
    source=(ROOT/module/"src/main/resources/plugin.yml").read_bytes().replace(b"\r\n",b"\n")
    if b"name: Qideng" not in source or contents.read("plugin.yml").replace(b"\r\n",b"\n")!=source:
        raise ValueError(f"stale plugin descriptor: {module}")
    required={
        "access":("Access","SessionOperator"),
        "agents":("PartnerCard","CompanionDuty","ModelRoles","CompanionStyles","SatchelLedger","Counsel"),
        "cloud":("SkyWalks","SouthDesk","SkyCourt","SkyDuel","SkyCombatRules","SkySpire",
                 "SkySocial","SkyRecycle","SavedRecycleReceipt","SkyPack","SkyUiCards","SkyDecor","HubStore","ContentRegistry"),
        "residents":("MarketRoute",),
        "skyvoice":("PartnerStudio",),
        "voice":("NearbyCaptions","VoiceInput","VoiceGate$Focus"),
        "society":("Greetings","NaturalChat","AskDirections"),
        "guild":("GuildRequest","CampGuide","CampEdges","TowerKeys"),
        "wardrobe":("Wardrobe","Covers","Wire$Selection","Wardrobe$Costumes"),
    }
    root="org/qiandengji/hudpilot" if module=="cloud" else "city/qideng/"+module
    names=contents.namelist()
    if len(set(names))!=len(names) or any(f"{root}/{k}.class" not in names for k in required.get(module,())):
        raise ValueError(f"incomplete or duplicate qd31 classes in {module}")
    if any(n.endswith((".ysm",".qdc",".wav",".sqlite")) or "model-roles.tsv" in n or "companions/" in n for n in names):
        raise ValueError(f"owner-only files in {module}")
    if module=="cloud":
        art=(HERE/SKY).read_bytes()
        if (sha256(art).hexdigest()!="1f65bd6555dca0f78fb91017e7ff66b1c13e900fc142965423b4cbde23ebfeb1"
                or sha1(art).hexdigest().encode("ascii") not in contents.read(f"{root}/SkyPack.class")):
            raise ValueError("SkyPack does not match the reviewed F-2 resource pack")
        if any(f"city/qideng/ui/{k}.class" not in names for k in ("Painted","Desk","Glaze","Traveller")):
            raise ValueError("missing shared Sky UI classes")
    if module=="commons":
        names=contents.namelist()
        required={"Commons","ChatDesk","Correspondents","Homesteads","HomeGuide","GardenWorld","GardenGuard","Titles","Parcel","StarterKit","FirstDay","GardenPages","Courtyard","Trail","LanternPath",
                  "Footpath","WalkingGround","Waypoints","Correspondents$Guidance","Correspondents$Sighting"}
        if len(set(names))!=len(names) or not all(f"city/qideng/commons/{k}.class" in names for k in required) or any(
                not re.fullmatch(r"city/qideng/(commons|session|ui)/[A-Za-z0-9_$]+[.]class",p) for p in set(names)-{"plugin.yml"}):
            raise ValueError("incomplete or unexpected Commons class or resource")
    if module=="wardrobe":
        verify_wardrobe(contents)
    if module=="guild":
        verify_guild(contents)


def verify_guild(contents):
    """The server owner's private district archive and runtime state must never ship."""
    allowed={"plugin.yml","aftermath.txt","camp_edges.tsv","charter.json","chronicles.txt","duties.json","echoes.tsv",
             "cooperation.tsv","expeditions.json","patrons.tsv","practices.tsv","relays.tsv","replies.tsv","ripples.tsv","rotations.tsv","trades.tsv"}
    names=contents.namelist()
    if len(set(names))!=len(names) or not allowed<=set(names) or any(
            not re.fullmatch(r"city/qideng/(session|guild)/[A-Za-z0-9_$]+[.]class",p) for p in set(names)-allowed):
        raise ValueError("unexpected guild resource")
    required={"Guild","GuardSpawn","LetterBook","Replies","Cooperation","Heritage","Blossom",
              "Lens","LensKit","Darkroom","Studio","AlbumStore","Quay","Tide","Catalogue","CityLink","PublicSquare"}
    if not all(f"city/qideng/guild/{name}.class" in names for name in required):
        raise ValueError("incomplete guild plugin")
    # The camera opens the operator's pack on boot. A stale pin breaks all of Guild.
    lens=contents.read("city/qideng/guild/LensKit.class")
    folk=sha256((HERE/"qideng-folk-26.3.zip").read_bytes()).hexdigest().encode("ascii")
    if folk not in lens or b"c2efd231d1cb64e13287b421d0bd38c0fea89efbdd32b9a32cadf472033692ea" not in lens:
        raise ValueError("camera must accept the verified previous and current resident art archives")
    if any("RosterLab" in name for name in names):
        raise ValueError("test-only spawn probe in guild plugin")
    for name in allowed:
        source=(ROOT/"guild/src/main/resources"/name).read_bytes().replace(b"\r\n",b"\n")
        if contents.read(name).replace(b"\r\n",b"\n")!=source:
            raise ValueError(f"stale guild resource: {name}")


def verify_wardrobe(contents):
    people=(ROOT/"society/src/main/resources/people.yml").read_text("utf8")
    known=set(re.findall(r'^  - "([a-z0-9]+)\|',people,re.M))
    island=(ROOT/"cloud/src/main/resources/config.yml").read_text("utf8")
    known.update(re.findall(r"^  npc_([a-z]+):",island,re.M))
    known.update(("jade","maple","dusk"))
    known.update(f"buddy{i}" for i in range(6))
    rows=contents.read("outfits/roster.txt").decode("ascii").splitlines()
    if set(rows)!=known or len(rows)!=len(known) or len(known)!=49:
        raise ValueError("expected 49 wardrobe identifiers")
    names=contents.namelist()
    codecs={p:contents.read(p) for p in names if p.startswith(("rip/","META-INF/LICENSE-"))}
    if sha256(manifest(codecs)).hexdigest()!="ed4fd93a5d0219879a7cadeef7f0cf49fcf3ce6de24ef9d30e8ffc06f13c74b4":
        raise ValueError("unexpected ModernYSM subset or license files")
    models={f"outfits/{key}.bin" for key in known}
    if len({contents.read(p) for p in models})!=49 or not all(2048<=contents.getinfo(p).file_size<=65536 for p in models):
        raise ValueError("invalid outfit set")
    ui={f"city/qideng/ui/{k}.class" for k in
        ("Desk","Glaze","Glaze$Fragment","Painted","Painted$Tab","Traveller","Traveller$Row")}
    import sys
    sys.path.insert(0,str(ROOT/"wardrobe"))
    from client_index import LABELS
    optional=contents.read("outfits/client.tsv").decode("utf8").splitlines()
    if len(optional)!=22 or {r.split("\t")[1] for r in optional}!=set(LABELS.values())|{"雪鸢"} or any(
            not re.fullmatch(r"[0-9a-f]{64}\t[^\t\r\n]{1,40}\t(男|女|通用)\t[a-zA-Z0-9_.,-]{1,1024}",r) for r in optional):
        raise ValueError("unexpected client list")
    allowed=models|set(codecs)|ui|{"outfits/client.tsv","outfits/roster.txt","META-INF/NOTICE.md","plugin.yml"}
    if len(set(names))!=len(names) or not allowed<=set(names) or any(
            not re.fullmatch(r"city/qideng/(session|wardrobe)/[A-Za-z0-9_$]+[.]class",p) for p in set(names)-allowed):
        raise ValueError("unexpected wardrobe resource")


def verify_delta(files):
    """Only the authentication plugin and its pin may change since qd30."""
    previous=HERE/"qideng-paper-26.3-qd30.zip"
    if sha256(previous.read_bytes()).hexdigest()!="4eeda3b1fc432dfc303faf12eedb53e5f1f714454d1b3862574079c902ddf905":
        raise ValueError("qd30 baseline mismatch")
    with ZipFile(previous) as old:
        changed={m for m in MODULES if old.read(f"plugins/qideng-{m}.jar")!=files[f"plugins/qideng-{m}.jar"]}
        pin=(sha256(files["plugins/qideng-access.jar"]).hexdigest()+"\n").encode("ascii")
        if changed!={"access"} or old.read("access.sha256")==pin or files["access.sha256"]!=pin:
            raise ValueError(f"expected only Access and its pin to change from qd30, got {sorted(changed)}")


def archive(path,files):
    with ZipFile(path,"w") as bundle:
        for name,data in sorted(files.items()):
            entry=ZipInfo(name)
            entry.create_system=0
            bundle.writestr(entry,data,compress_type=ZIP_DEFLATED,compresslevel=9)
    with ZipFile(path) as bundle:
        if set(bundle.namelist())!=set(files) or any(bundle.read(k)!=v for k,v in files.items()):
            raise ValueError("archive mismatch")


def main():
    sys.path.insert(0,str(ROOT))
    from agents.verify_world import check_bundle
    check_bundle(HERE/WORLD)
    out=ROOT/"cloud/build"
    files={}
    for module in MODULES:
        name=f"qideng-{module}.jar"
        jar=(ROOT/module/"build"/name).read_bytes()
        with ZipFile(BytesIO(jar)) as contents:
            verify_plugin(module,contents)
            for path in (() if module in ("guild","wardrobe") else contents.namelist()):
                if not path.endswith(".class") and path not in {
                    "plugin.yml","config.yml","server.py","qiandeng-v3.schem","content.yml"} and not (
                    (module=="agents" and path in ("companions.recipes","companions.voices","traveller-roles.tsv")) or
                    (module=="society" and path=="people.yml") or (module=="skyvoice" and path=="cast.tsv")):
                    raise ValueError(f"unexpected resource in {name}")
        files["plugins/"+name]=jar
    for source in (ROOT.parents[1]/"LICENSE",HERE/"README.md",HERE/"check_update.py"):
        files[source.name]=source.read_bytes().replace(b"\r\n",b"\n")
    files["access.sha256"]=(sha256(files["plugins/qideng-access.jar"]).hexdigest()+"\n").encode("ascii")
    verify_delta(files)
    files["SHA256SUMS"]=manifest(files)
    archive(out/NAME,files)
    sys.path.insert(0,str(ROOT/"wardrobe"))
    from lookbook import make
    archive(out/GUIDE,{"qideng-lookbook.html":make(),"LICENSE":files["LICENSE"]})
    sums=manifest({f.name:f.read_bytes() for f in (out/NAME,out/GUIDE,HERE/SKY,HERE/"qideng-folk-26.3.zip",HERE/WORLD)})
    (out/"SHA256SUMS").write_bytes(sums)
    print(sums.decode("ascii"),end="")


if __name__=="__main__":
    main()

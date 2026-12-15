"""Assemble the tested Qideng plugin update. Never package runtime directories."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from io import BytesIO

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
MODULES=("access","agents","cloud","commons","core","frontier","growth","residents","skyvoice","society","voice","workshop")
NAME="qideng-paper-26.3-qd7.zip"


def manifest(files):
    return "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(files.items())).encode()


def main():
    out=ROOT/"cloud/build"
    files={}
    for module in MODULES:
        name=f"qideng-{module}.jar"
        jar=(ROOT/module/"build"/name).read_bytes()
        with ZipFile(BytesIO(jar)) as contents:
            if contents.testzip() or b"name: Qideng" not in contents.read("plugin.yml"):
                raise ValueError(name)
            for path in contents.namelist():
                if not path.endswith(".class") and path not in {
                    "plugin.yml","config.yml","server.py","qiandeng-v3.schem","content.yml"} and not (
                    module=="society" and path=="people.yml"):
                    raise ValueError(f"unexpected resource in {name}")
        files["plugins/"+name]=jar
    for source in (ROOT.parents[1]/"LICENSE",HERE/"README.md"):
        files[source.name]=source.read_bytes().replace(b"\r\n",b"\n")
    files["SHA256SUMS"]=manifest(files)
    with ZipFile(out/NAME,"w") as bundle:
        for name,data in sorted(files.items()):
            entry=ZipInfo(name)
            entry.create_system=0
            bundle.writestr(entry,data,compress_type=ZIP_DEFLATED,compresslevel=9)
    with ZipFile(out/NAME) as bundle:
        if set(bundle.namelist())!=set(files) or any(bundle.read(k)!=v for k,v in files.items()):
            raise ValueError("archive mismatch")
    sums=manifest({f.name:f.read_bytes() for f in (out/NAME,HERE/"qideng-sky-26.3.zip",HERE/"qideng-folk-26.3.zip")})
    (out/"SHA256SUMS").write_bytes(sums)
    print(sums.decode("ascii"),end="")


if __name__=="__main__":
    main()

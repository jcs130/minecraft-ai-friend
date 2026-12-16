"""Read the overworld's Paper 26.3 metadata from an offline copy, never write installation approval."""
import argparse
from pathlib import Path
import uuid
import nbtlib


def identity(overworld):
    data=nbtlib.load(overworld/'data/paper/metadata.dat')['data']['uuid']
    if len(data)!=4:raise ValueError("bad Paper world identity")
    return str(uuid.UUID(bytes=b''.join(int(i).to_bytes(4,"big",signed=True) for i in data)))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("overworld",type=Path)
    print(identity(parser.parse_args().overworld))

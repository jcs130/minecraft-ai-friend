"""Build public compile-time dependencies and then QidengAgents, using this checkout only."""
from pathlib import Path
import argparse
import sys

BASE=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(BASE),str(BASE/"core"/"it")]
from build import build, fetch
from voice.replay import SVC_NAME, SVC_SHA, SVC_URL


def assemble(cache):
    svc=fetch(cache/SVC_NAME, SVC_URL, SVC_SHA)
    residents=build("residents",cache)
    growth=build("growth",cache)
    voice=build("voice",cache,[residents,svc])
    return build("agents",cache,[residents,growth,voice])


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache",type=Path,default=BASE/".lab")
    assemble(parser.parse_args().cache.resolve())

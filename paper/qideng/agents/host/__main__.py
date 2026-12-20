"""Start exactly one configured local ordinary player. No default credentials or target."""
import argparse
import os
from pathlib import Path
import sys

from .process import player, serve


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile",required=True,type=Path)
    args=parser.parse_args()
    if os.name!="nt":
        os.umask(0o077)
    try:
        with player(args.profile) as ctrl:
            return serve(ctrl)
    except KeyboardInterrupt:
        return 130
    except BrokenPipeError:
        return 4
    except Exception as exc:
        # Never expose input lines, chat, credentials or local file names to the language model.
        print("local player unavailable ("+type(exc).__name__+")",file=sys.stderr)
        return 2


if __name__=="__main__":
    raise SystemExit(main())

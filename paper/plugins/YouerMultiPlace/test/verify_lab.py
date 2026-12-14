"""Check the isolated three-placement replay described in README.md."""
from argparse import ArgumentParser
from pathlib import Path


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    print("PASS", label)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("--door-z", type=int, default=108)
    args = parser.parse_args()
    lines = args.log.read_text(encoding="utf-8", errors="replace").splitlines()

    def matches(text):
        return [line.split("QD_", 1)[-1] for line in lines if text in line]

    check(not matches("Could not pass event BlockMultiPlaceEvent"), "no multi-event exceptions")
    check(len(matches("QD_MULTI begin count=2")) == 3, "three two-cell events")
    for denied, count in (("true", 1), ("false", 2)):
        header = f"QD_MULTI begin count=2 xGuard={denied} primary=true same=true"
        check(len(matches(header)) == count, f"primary state bound, xGuard={denied}")
        check(len(matches(f"QD_MULTI monitor cancelled={denied}")) == count,
              f"cancelled={denied} matches expected count")
    check(not matches("QD_MULTI unbound"), "no unbound block state")
    cells = [
        (110, 71, 106, "WHITE_BED"), (111, 71, 106, "WHITE_BED"),
        (110, 71, args.door_z, "OAK_DOOR"), (110, 72, args.door_z, "OAK_DOOR"),
        (119, 71, 113, "RED_BED"), (120, 71, 113, "RED_BED"),
    ]
    for x, y, z, name in cells:
        xyz = f"{x},{y},{z}"
        marker = f"QD_MULTI xyz={xyz} world=world loc=world old=AIR live={name} verified=true"
        check(len(matches(marker)) == 1, f"{xyz} world and old/live")
        expected = name if x < 119 else "AIR"
        check(len(matches(f"QD_MULTI next xyz={xyz} type={expected}")) == 1, f"{xyz} final {expected}")
        check(not matches(f"QD_PLACE mode=single xyz={xyz} "), f"{xyz} no duplicate single dispatch")
    check(len(matches("QD_PLACE mode=multi")) == 3, "base subscribers see all multi events")
    ordinary = matches("QD_PLACE mode=single xyz=110,71,114 live=OAK_PLANKS old=AIR")
    check(len(ordinary) == 1 and "cancelled=false" in ordinary[0], "ordinary place remains functional")


if __name__ == "__main__":
    main()

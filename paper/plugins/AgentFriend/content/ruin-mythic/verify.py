"""Offline checks for the two MythicMobs data files. Never writes a server directory."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import re

import yaml


ROOT = Path(__file__).resolve().parent
MOBS = Path("Mobs/qiandengji-ruins-mobs.yml")
SKILLS = Path("Skills/qiandengji-ruins-skills.yml")
BASELINE = {
    MOBS: "4702b1c6c2ea9b8889cea033f979e2be14fb40f0ba8d8f5aee4b822f8ec3300d",
    SKILLS: "f328e0d7d15fe1f0df769a35e85bc696ddefcdd53591b9ade1c71b5fa0ba22b4",
}
TIMER = re.compile(r"skill\{s=(QD_Ruins_[A-Za-z]+)\} @self ~onTimer:(\d+)")
RING = re.compile(r"effect:particlering\{particle=[a-z_]+;radius=(1\.65|0\.8|1\.1);points=(18|12|14);amount=1\} @self")
SOUND = re.compile(r"sound\{s=[a-z._]+;v=0\.55;p=[\d.]+\} @self")
POTION = re.compile(r"potion\{type=(GLOWING|SPEED|RESISTANCE|SLOWNESS|WEAKNESS|REGENERATION);duration=(\d+);level=(\d+)\} @self")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def unique_mapping(loader, node):
    pairs = loader.construct_pairs(node, deep=True)
    require(len(dict(pairs)) == len(pairs), f"duplicate YAML key at {node.start_mark}")
    return dict(pairs)


class UniqueLoader(yaml.SafeLoader):
    pass


UniqueLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, unique_mapping)


def inspect_pack(text, definitions):
    # Reconstruct exactly the original Windows file after replacing only the ten timers.
    old, count = TIMER.subn("skill{s=QD_Ruins_Rally} @self ~onTimer:140", text)
    digest = hashlib.sha256(old.replace("\n", "\r\n").encode()).hexdigest()
    require(count == 10 and digest == BASELINE[MOBS], "boss definitions changed beyond timers")
    mobs = yaml.load(text, Loader=UniqueLoader)
    skills = yaml.load(definitions, Loader=UniqueLoader)
    require(len(mobs) == len(skills) == 10, "expected ten bosses and ten skills")
    plan = {}
    for key, mob in mobs.items():
        trigger, = mob["Skills"]
        skill, timer = TIMER.fullmatch(trigger).groups()
        period = int(timer)
        definition = skills.pop(skill)
        require(set(definition) == {"Skills", "Cooldown"}, skill)
        require(150 <= period <= 250 and 0 < definition["Cooldown"] * 20 < period, skill)
        lines = definition["Skills"]
        require(RING.fullmatch(lines[0]) and SOUND.fullmatch(lines[1]), skill)
        phases = []
        tick = 0
        for action in lines[2:]:
            if RING.fullmatch(action):
                continue
            if match := re.fullmatch(r"delay (\d+)", action):
                tick += int(match[1])
                continue
            match = POTION.fullmatch(action)
            require(match, f"{skill}: unexpected mechanic {action!r}")
            effect, duration, level = match[1].lower(), int(match[2]), int(match[3])
            require(0 < duration <= 60 and tick + duration < period, skill)
            require(level <= (6 if effect == "slowness" else 1), skill)
            phases.append((tick, effect, duration, level))
        require(phases[0][:2] == (0, "glowing") and 22 <= phases[0][2] <= 32, skill)
        require(len(phases) >= 3 and phases[1][0] == phases[0][2], skill)
        plan[key.removeprefix("QD_Ruin_")] = (mob["Type"], period, tuple(phases))
    require(len({tuple(p[1:] for p in effects[1:]) for _, _, effects in plan.values()}) == 10,
            "boss effects must differ beyond timers and warnings")
    return plan


def verify_probe(log, plan):
    """Check two full native cycles per boss against the same tick clock as the probe."""
    text = log.read_text(encoding="utf8", errors="replace")
    require(text.count("QA_COMPLETE") == 1 and "QA_FAILED" not in text, "probe did not finish")
    spawned = dict(re.findall(r"QA_SPAWN (\w+) (\w+) ", text))
    require(spawned == {name: t for name, (t, _, _) in plan.items()}, "wrong spawns")
    finals = re.findall(r"QA_FINAL (\w+) ([\d.]+) (\w+)", text)
    require(len(finals) == 11 and all(alive == "true" for _, _, alive in finals), "missing sentinel or boss")
    require(("bystander", "20.0", "true") in finals, "bystander health changed")
    observed = defaultdict(set)
    for line in text.splitlines():
        if "QA_EFFECT " not in line:
            continue
        tick, name, effect, duration, level, cancelled = line.split("QA_EFFECT ")[1].split()
        require(name in plan and cancelled == "false", line)
        observed[name].add((int(tick), effect, int(duration), int(level)))
    for name, (_, period, phases) in plan.items():
        start = min(t for t, *effect in observed[name] if tuple(effect) == phases[0][1:])
        for t, *effect in phases:
            for offset in (start, start + period):
                require((t + offset, *effect) in observed[name], f"{name} missing {effect} at {t + offset}")
    return {"cyclesVerified": 2 * len(plan), "bystanderEffects": 0}


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--baseline", type=Path, help="Original MythicMobs directory before installation")
    args.add_argument("--probe", type=Path, help="Native isolated RuinProbe log")
    options = args.parse_args()
    if options.baseline:
        for path, digest in BASELINE.items():
            require(hashlib.sha256((options.baseline / path).read_bytes()).hexdigest() == digest,
                    f"baseline drift: {path}")
    plan = inspect_pack((ROOT / MOBS).read_text(encoding="utf8"), (ROOT / SKILLS).read_bytes())
    report = {"bosses": len(plan), "baselineChecked": bool(options.baseline),
              "sha256": {f.as_posix(): hashlib.sha256((ROOT / f).read_bytes()).hexdigest() for f in BASELINE}}
    if options.probe:
        report["native"] = verify_probe(options.probe, plan)
    print(json.dumps(report, indent=2))

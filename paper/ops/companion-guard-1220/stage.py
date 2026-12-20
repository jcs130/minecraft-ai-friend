"""Compile the guard overlay without installing it or touching the running server."""
import importlib.util
import argparse
from hashlib import sha256
from pathlib import Path
import json
import os
import re
import subprocess
import zipfile

HERE = Path(__file__).resolve().parent
OBSERVER = HERE.parent / 'companion-visibility-1220'
spec = importlib.util.spec_from_file_location('observer_build', OBSERVER / 'stage.py')
obs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(obs)
BASE = '67bbacc8f7037c7fd9ee15d96d9a44e777d7df74909f26feb793cb253e54c71c'
VERSION = '0.1.96-per-body-guard'
NAME = 'NativeMaidCompanionSupport'
PACKAGE = 'local/tlmcompat/hybrid/'


def without_lines(jdk, folder, names):
    output = subprocess.check_output([jdk / 'javap', '-J-Duser.language=en', '-J-Duser.country=US',
        '-private', '-verbose', '-classpath', folder, *[s[:-6].replace('/', '.') for s in sorted(names)]])
    return [s for s in output.splitlines() if not re.match(
        rb'^Classfile |^  (?:Last modified|SHA-256 checksum) |^ +line [0-9]+: ', s)]


def build():
    parser = argparse.ArgumentParser(description=__doc__)
    for opt in ('bridge', 'jdk', 'classpath', 'out'):
        parser.add_argument('--' + opt, type=Path, required=True)
    args = parser.parse_args()
    jar, jdk, out = args.bridge.resolve(), args.jdk.resolve(), args.out.resolve()
    obs.check(sha256(jar.read_bytes()).hexdigest() == BASE, 'Rebase on the current observer bridge')
    cp = str(jar) + os.pathsep + args.classpath.read_text('utf-8-sig').strip()
    out.mkdir(parents=True, exist_ok=False)
    src = out / 'sources'
    src.mkdir()
    java = NAME + '.java'
    body = src / java
    body.write_bytes((obs.HYBRID / java).read_bytes().replace(b'\r\n', b'\n'))
    obs.patch(src, obs.SOURCES[java])
    obs.patch(src, OBSERVER / (java + '.diff'))
    with zipfile.ZipFile(jar) as old:
        reference = obs.compile_classes(jdk, cp, out / 'reference', [body])
        outer = PACKAGE + NAME + '.class'
        nested = set(reference) - {outer}
        obs.check(len(nested) > 0 and reference[outer] == old.read(outer), 'Source differs from installed outer class')
        obs.check(without_lines(jdk, out / 'reference', nested) == without_lines(jdk, jar, nested),
                  'Installed nested guards differ beyond line offsets')
        obs.patch(src, HERE / 'guard.diff')
        compiled = obs.compile_classes(jdk, cp, out / 'candidate', [body, HERE / 'GuardRoster.java'])
        added = set(compiled) - set(reference)
        obs.check(added == {PACKAGE + 'GuardRoster.class', PACKAGE + 'GuardRoster$Slot.class'}
                  and not added.intersection(old.namelist()), 'Unexpected roster classes')
        same = nested - {PACKAGE + NAME + '$Guard.class'}
        obs.check(without_lines(jdk, out / 'reference', same) == without_lines(jdk, out / 'candidate', same),
                  'Unexpected changes to nested decision types')
        updates = {k: v for k, v in compiled.items() if k not in same}
        obs.check(set(updates) == {outer, PACKAGE + NAME + '$Guard.class'} | added, 'Unexpected changes')
        meta = old.read('plugin.yml')
        obs.check(meta.count(obs.VERSION.encode()) == 1, 'Unexpected plugin version')
        updates['plugin.yml'] = meta.replace(obs.VERSION.encode(), VERSION.encode())
        artifact = out / ('QiandengjiMaidBridge-' + VERSION + '.jar')
        names = sorted(set(old.namelist()) | added)
        with zipfile.ZipFile(artifact, 'x') as dest:
            for name in names:
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                dest.writestr(entry, updates[name] if name in updates else old.read(name),
                              compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(artifact) as check:
            obs.check(not check.testzip() and check.namelist() == names, 'Archive invalid')
            for name in names:
                obs.check(check.read(name) == (updates[name] if name in updates else old.read(name)), name)
        report = dict(version=VERSION, baseline=BASE, sha256=sha256(artifact.read_bytes()).hexdigest(),
                      changed=sorted(set(updates) - added), added=sorted(added), unchanged=len(names)-len(updates))
        (out / 'proof.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
        print('candidate', VERSION, report['sha256'], 'unchanged', report['unchanged'])


if __name__ == '__main__':
    build()

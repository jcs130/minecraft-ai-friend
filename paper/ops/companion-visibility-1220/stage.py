"""Build an isolated observer candidate against the verified 0.1.95 deployment."""
import argparse
from hashlib import sha256
import json
import os
import re
from pathlib import Path
import subprocess
import zipfile

HERE = Path(__file__).resolve().parent
HYBRID = HERE.parents[1] / 'integrations/touhou-maids/hybrid-src/local/tlmcompat/hybrid'
BASE = '70ca1e6f0fcde61e3e197a6e8648a762cfd38bde9188efbae07d19ac5b3782bf'
ORIGINAL = '0.1.95-trial-guard'
VERSION = ORIGINAL + '-observer.1'
SOURCES = {
    'NativeMaidCompanionSupport.java': HERE.parent / 'ruins-1215/NativeMaidCompanionSupport.java.diff',
    'NativeMaidMagicSupport.java': HERE / 'restore-magic.diff',
}
EXTRA = ('CompanionCombatEvents.java', 'CompanionCombatFrame.java')


def check(ok, why):
    if not ok:
        raise ValueError(why)


def patch(src, path):
    subprocess.run(['git', '-c', 'core.autocrlf=false', 'apply', '--unidiff-zero', '--whitespace=nowarn', '-'],
                   input=path.read_bytes().replace(b'\r\n', b'\n'), cwd=src, check=True)


def compile_classes(jdk, cp, dst, files):
    dst.mkdir()
    opts = ['-proc:none', '-implicit:none', '--release', '21', '-encoding', 'UTF-8',
            '-classpath', cp, '-d', dst, *files]
    argfile = dst.with_suffix('.args')
    argfile.write_text('\n'.join('"' + str(arg).replace('\\', '/') + '"' for arg in opts), 'utf8')
    subprocess.run([jdk / 'javac', '@' + str(argfile)], check=True)
    return {file.relative_to(dst).as_posix(): file.read_bytes() for file in dst.rglob('*.class')}


def build():
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ('bridge', 'classpath', 'jdk', 'out'):
        parser.add_argument('--' + option, type=Path, required=True)
    args = parser.parse_args()
    jar = args.bridge.resolve()
    check(sha256(jar.read_bytes()).hexdigest() == BASE, 'Deployment changed, rebase before building')
    jdk = args.jdk.resolve()
    cp = str(jar) + os.pathsep + args.classpath.read_text('utf-8-sig').strip()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    src = out / 'sources'
    src.mkdir()
    pins = json.loads((HERE.parent / 'companion-1215/pins.json').read_text('utf8'))
    for name, diff in SOURCES.items():
        f = src / name
        f.write_bytes((HYBRID / name).read_bytes().replace(b'\r\n', b'\n'))
        patch(src, diff)
        check(sha256(f.read_bytes()).hexdigest() == pins[name]['base'], 'Baseline source mismatch: ' + name)
    with zipfile.ZipFile(jar) as old:
        reference = compile_classes(jdk, cp, out / 'reference', sorted(src.glob('*.java')))
        check(len(reference) == 11 and all(old.read(k) == v for k, v in reference.items()),
              'Runtime class mismatch, check JDK and dependencies')
        for name in SOURCES:
            patch(src, HERE / (name + '.diff'))
        all_sources = sorted(src.glob('*.java')) + [HERE / s for s in EXTRA]
        compiled = compile_classes(jdk, cp, out / 'candidate', all_sources)
        added = compiled.keys() - reference.keys()
        check(added and all(k.startswith('local/tlmcompat/hybrid/CompanionCombat') and k not in old.namelist()
                            for k in added), 'Unreviewed class addition')
        # Added source lines move inner-class line numbers. Keep the shipped nested
        # classes byte-for-byte after checking every other javap -v attribute.
        nested = sorted(k for k in reference if '$' in k)
        def nested_dump(folder):
            targets = [name[:-6].replace('/', '.') for name in nested]
            dump = subprocess.check_output([jdk / 'javap', '-J-Duser.language=en', '-J-Duser.country=US',
                                            '-private', '-verbose', '-classpath', out / folder, *targets])
            return [s for s in dump.splitlines() if not re.match(
                rb'^Classfile |^  (?:Last modified|SHA-256 checksum) |^ +line [0-9]+: ', s)]
        check(nested_dump('reference') == nested_dump('candidate'), 'Nested class logic changed')
        for name in nested:
            compiled[name] = reference[name]
        changed = {k for k, v in reference.items() if compiled.get(k) != v}
        check(changed == {'local/tlmcompat/hybrid/' + name[:-5] + '.class' for name in SOURCES},
              'Unexpected class changes')
        meta = old.read('plugin.yml')
        check(meta.count(ORIGINAL.encode()) == 1, 'Version mismatch')
        compiled['plugin.yml'] = meta.replace(ORIGINAL.encode(), VERSION.encode())
        output = out / ('QiandengjiMaidBridge-' + VERSION + '.jar')
        names = sorted(set(old.namelist()) | added)
        with zipfile.ZipFile(output, 'x') as dest:
            for name in names:
                item = zipfile.ZipInfo(name)
                item.create_system = 3
                dest.writestr(item, compiled[name] if name in compiled else old.read(name),
                              compress_type=zipfile.ZIP_DEFLATED)
        with zipfile.ZipFile(output) as result:
            check(not result.testzip() and result.namelist() == names, 'Bad candidate archive')
            for name in names:
                check(result.read(name) == (compiled[name] if name in compiled else old.read(name)), name)
        report = dict(version=VERSION, baseline=BASE, sha256=sha256(output.read_bytes()).hexdigest(),
                      referenceClasses=len(reference), changed=sorted(changed), added=sorted(added),
                      unchanged=len(names) - len(changed) - len(added) - 1)
        (out / 'proof.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
        print('Candidate', VERSION, report['sha256'], 'unchanged entries', report['unchanged'])


if __name__ == '__main__':
    build()

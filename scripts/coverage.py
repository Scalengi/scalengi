#!/usr/bin/env python3
"""Which lines the tests run, and whether a change is tested.

  clean                  forget earlier runs and earlier builds of the services
  run <command...>       run a command with instrumented Rust servers and tests
  rust <report>          write what those runs covered, as LCOV
  check [--base <ref>]   total of each component against its floor, then the changed lines

`check` reads every report under reports/coverage. Thresholds: config/coverage.json, which
scripts/check-protections.py keeps from going down unnoticed.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CONFIG = 'config/coverage.json'
REPORTS = Path('reports/coverage')
COMPONENTS = {'core-api': 'services/core-api/', 'identity-api': 'services/identity-api/', 'web': 'apps/web/src/'}


def instrumented():
    """The environment of an instrumented build, in a directory of its own."""
    env = dict(os.environ, CARGO_TARGET_DIR=str(ROOT / '.tools/coverage'),
               PATH=f"{ROOT / '.tools'}{os.pathsep}{os.environ['PATH']}")
    shown = subprocess.run(['cargo', 'llvm-cov', 'show-env', '--sh', '--no-cfg-coverage'], cwd=ROOT, env=env,
                           check=True, stdout=subprocess.PIPE, text=True).stdout
    for word in shlex.split(shown):
        name, separator, value = word.partition('=')
        if separator:
            env[name] = value
    return env


def rust_test_lines(text):
    """Lines of the `#[cfg(test)] mod … { }` blocks: tests do not count as tested code."""
    found, inside, previous = set(), False, ''
    for number, line in enumerate(text.splitlines(), 1):
        if previous.startswith('#[cfg(test)]') and re.match(r'(pub )?mod \w+ \{', line):
            inside = True
        if inside:
            found.add(number)
            inside = not line.startswith('}')
        previous = line
    return found


def read(root, reports):
    """{file: {line: ran}}. A browser report only adds hits: the unit report says which
    lines of the web application are executable."""
    covered, seen = {}, {}
    for report in sorted(reports):
        target = seen if 'browser' in report.parts else covered
        name = None
        for line in report.read_text().splitlines():
            if line.startswith('SF:'):
                path = Path(line[3:])
                if path.is_absolute():
                    path = path.relative_to(root)
                elif not (root / path).is_file():
                    path = Path('apps/web') / path
                name = path.as_posix()
            elif line.startswith('DA:'):
                number, hits = line[3:].split(',')[:2]
                lines = target.setdefault(name, {})
                lines[int(number)] = lines.get(int(number), False) or int(hits) > 0
    for name, lines in covered.items():
        for number in lines:
            lines[number] = lines[number] or seen.get(name, {}).get(number, False)
        if name.endswith('.rs'):
            for number in rust_test_lines((root / name).read_text()):
                lines.pop(number, None)
    return covered


def changed_lines(root, base):
    """{file: added or modified lines} between a commit and the working copy."""
    # Git gives its hooks variables that name one repository, whatever the directory.
    env = {name: value for name, value in os.environ.items() if not name.startswith('GIT_')}
    diff = subprocess.run(['git', '-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff',
                           '--src-prefix=a/', '--dst-prefix=b/', base, '--', *COMPONENTS.values()],
                          cwd=root, env=env, check=True, capture_output=True, text=True).stdout
    changed, name = {}, None
    for line in diff.splitlines():
        if line.startswith('+++ '):
            name = line[6:] if line.startswith('+++ b/') else None
        elif name and (hunk := re.match(r'@@ -\S+ \+(\d+)(?:,(\d+))? @@', line)):
            start, count = int(hunk[1]), int(hunk[2] or 1)
            changed.setdefault(name, set()).update(range(start, start + count))
    return changed


def spans(numbers):
    """[3, 4, 5, 9] as [(3, 5), (9, 9)]."""
    found = []
    for number in sorted(numbers):
        if found and found[-1][1] == number - 1:
            found[-1] = (found[-1][0], number)
        else:
            found.append((number, number))
    return found


def check(root, base):
    """(report in Markdown, errors, warnings, untested spans by file)."""
    config = json.loads((root / CONFIG).read_text())
    covered = read(root, [path for path in (root / REPORTS).rglob('*') if path.suffix in ('.lcov', '.info')])
    errors, warnings = [], []
    text = ['## Test coverage', '', '| Component | Lines run by a test | Floor |', '| --- | --- | --- |']
    for name, prefix in COMPONENTS.items():
        lines = [ran for file, found in covered.items() if file.startswith(prefix) for ran in found.values()]
        floor = config['floors'][name]
        if not lines:
            errors.append(f'{name}: no coverage report')
            continue
        share = 100 * sum(lines) / len(lines)
        text.append(f'| {name} | {share:.1f} % ({sum(lines)} of {len(lines)}) | {floor} % |')
        if share < floor:
            errors.append(f'{name}: {share:.2f} % of the lines are tested, below the floor of {floor} %')
    changed = {file: {number: covered[file][number] for number in numbers if number in covered[file]}
               for file, numbers in changed_lines(root, base).items() if file in covered}
    total = sum(len(lines) for lines in changed.values())
    missing = {file: spans(number for number, ran in lines.items() if not ran) for file, lines in changed.items()}
    missing = {file: found for file, found in missing.items() if found}
    rule = config['changedLines']
    if total:
        tested = sum(sum(lines.values()) for lines in changed.values())
        share = 100 * tested / total
        text += ['', f'**Changed lines: {share:.1f} % tested** ({tested} of {total}, minimum {rule["minimum"]} %).']
        if share < rule['minimum']:
            message = f'{share:.1f} % of the changed lines are tested, below {rule["minimum"]} %'
            (errors if rule['blocking'] else warnings).append(message)
        if missing:
            text += ['', 'Changed lines that no test runs:', '']
            text += [f'- `{file}`: ' + ', '.join(str(a) if a == b else f'{a}–{b}' for a, b in found)
                     for file, found in sorted(missing.items())]
    else:
        text += ['', 'No changed line to test in the application code.']
    return '\n'.join(text) + '\n', errors, warnings, missing


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('clean')
    commands.add_parser('run').add_argument('words', nargs=argparse.REMAINDER)
    commands.add_parser('rust').add_argument('report')
    commands.add_parser('check').add_argument('--base', default='HEAD^1')
    args = parser.parse_args()
    if args.command == 'clean':
        # A restored cache holds the binaries and the results of another commit.
        return subprocess.call(['cargo', 'llvm-cov', 'clean', '--workspace'], env=instrumented())
    if args.command == 'run':
        return subprocess.call(args.words, env=instrumented())
    if args.command == 'rust':
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        return subprocess.call(['cargo', 'llvm-cov', 'report', '--lcov', '--output-path', args.report],
                               env=instrumented())
    report, errors, warnings, missing = check(ROOT, args.base)
    print(report)
    if summary := os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(summary, 'a') as stream:
            stream.write(report)
    in_github = bool(os.environ.get('GITHUB_ACTIONS'))
    if in_github:
        # GitHub shows them on the lines of the pull request, ten at most per step.
        for file, start, end in [(file, a, b) for file, found in sorted(missing.items()) for a, b in found][:8]:
            print(f'::warning file={file},line={start},endLine={end},title=Not tested::No test runs these lines')
    for kind, messages in (('warning', warnings), ('error', errors)):
        for message in messages:
            print(f'::{kind}::{message}' if in_github else f'{kind}: {message}', file=sys.stdout)
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main())

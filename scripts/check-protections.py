#!/usr/bin/env python3
"""List what a change removes from the protections of the project.

    python3 scripts/check-protections.py [--base <commit>]   (default: origin/main)

A change can turn the CI green by removing a test, skipping one, accepting a flaw or
dropping a step. Each of these can be right, but a person decides: the CI then waits for
the approval of the `lowered-protections` environment, for that commit only.

Exit code 0: nothing lowered. 3: something is, listed on standard output. Standard library only.
"""
import argparse
from collections import Counter
import json
import os
from pathlib import PurePosixPath
import re
import subprocess
import sys

LOWERED = 3
CASE = re.compile(r'(?<![.\w])(?:it|test)(?:\.each\b[^\n]*)?\(|^\s*(?:async )?def test_|#\[(?:tokio::)?test\b', re.M)
ASSERTION = re.compile(r'\bexpect(?:\.\w+)?\(|\bassert\w*!?[\s(.]|\bself\.assert\w+\(')
# What hides a test, a finding or a failure. Each is counted, wherever it is written.
SILENCERS = {
    'a test is skipped or focused': re.compile(
        r'\b(?:it|test|describe)\.(?:skip|only|todo|skipIf|runIf|fixme)\b|\bx(?:it|describe)\(|#\[ignore|@unittest\.skip|\bself\.skipTest\('),
    'a lint, type or security rule is silenced': re.compile(
        r'eslint-disable|@ts-(?:ignore|nocheck|expect-error)|#!?\[allow\(|gitleaks:allow|zizmor: ?ignore|trivy:ignore|nosemgrep'),
    'a failure is masked': re.compile(r'continue-on-error:\s*(?!false)|\|\|\s*(?:true|:)(?:\s|$)|\bif:\s*false\b'),
}
SOURCES = {'.ts', '.tsx', '.mjs', '.js', '.rs', '.py', '.yml', '.yaml', '.sh', '.toml'}
# Lines of a workflow that carry no check.
NEUTRAL = re.compile(r'(?:#|name:|key:|restore-keys:|rust-\$|path:|version:|cache:|retention-days:|timeout-minutes:|'
                     r'node-version|python-version|runs-on:|steps:|with:|env:|~/|target$|\.tools/|reports/)')
ITSELF = 'scripts/check-protections.py'


class Tree:
    """The files of one commit, or of the working tree when `commit` is None."""

    def __init__(self, commit=None, root='.'):
        self.commit, self.root = commit, root
        args = ['ls-tree', '-r', '--name-only', commit] if commit else ['ls-files', '--cached', '--others', '--exclude-standard']
        self.names = set(git(root, *args).splitlines())
        self.read_files = {}

    def read(self, name):
        if name not in self.names:
            return ''
        if name not in self.read_files:
            if self.commit:
                self.read_files[name] = git(self.root, 'show', f'{self.commit}:{name}')
            else:
                try:
                    with open(f'{self.root}/{name}', encoding='utf-8', errors='replace') as stream:
                        self.read_files[name] = stream.read()
                except (FileNotFoundError, IsADirectoryError):
                    self.read_files[name] = ''
        return self.read_files[name]

    def json(self, name):
        text = self.read(name)
        return json.loads(text) if text else {}


def git(root, *args):
    # Git gives its hooks variables that name one repository, whatever the directory.
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    return subprocess.run(['git', '-C', str(root), *args], check=True, capture_output=True, env=env).stdout.decode('utf-8', 'replace')


def is_test(name):
    path = PurePosixPath(name)
    return 'tests' in path.parts or re.search(r'\.test\.\w+$|^test[-_]', path.name) is not None


def changed_files(root, base, head):
    """Pairs (name before, name after) of the files that changed; None on the missing side."""
    args = ['diff', '--name-status', '-M', base] + ([head] if head else [])
    pairs = []
    for line in git(root, *args).splitlines():
        status, *names = line.split('\t')
        pairs.append((names[0], names[-1]) if status[0] in 'RM' or status[0] == 'T'
                     else (None, names[-1]) if status[0] in 'AC' else (names[0], None))
    if not head:
        pairs += [(None, name) for name in git(root, 'ls-files', '--others', '--exclude-standard').splitlines()]
    return pairs


def lowered_tests(before, after, pairs):
    for old, new in pairs:
        if not old:
            continue
        was, now = before.read(old), after.read(new) if new else ''
        cases = len(CASE.findall(was)), len(CASE.findall(now))
        checks = len(ASSERTION.findall(was)), len(ASSERTION.findall(now))
        if not new and is_test(old):
            yield f'{old}: test file removed'
        elif PurePosixPath(old).suffix not in SOURCES:
            continue
        elif cases[1] < cases[0]:
            yield f'{old}: {cases[0]} tests before, {cases[1]} now'
        elif is_test(old) and checks[1] < checks[0]:
            yield f'{old}: {checks[0]} assertions before, {checks[1]} now'


def lowered_silencers(before, after, pairs):
    for old, new in pairs:
        # The rule names below are text here and in its test, not silencers.
        if not new or PurePosixPath(new).suffix not in SOURCES or new in (ITSELF, 'tests/pipeline/test_protections.py'):
            continue
        for what, pattern in SILENCERS.items():
            if len(pattern.findall(after.read(new))) > (len(pattern.findall(before.read(old))) if old else 0):
                yield f'{new}: {what}'


def steps(tree):
    """The lines of the workflows and hooks that do something, by file."""
    found = {}
    for name in tree.names:
        if name.startswith(('.github/workflows/', '.githooks/')):
            for line in tree.read(name).splitlines():
                line = re.sub(r'^\s*-?\s*', '', line).strip()
                line = re.sub(r'@[0-9a-f]{40}.*|@sha256:[0-9a-f]{64}', '', line)
                line = re.sub(r'^run:\s*', '', line)
                if len(line) > 3 and not NEUTRAL.match(line):
                    found.setdefault(name, Counter())[line] += 1
    return found


def lowered_steps(before, after):
    was, now = steps(before), steps(after)
    # A step moved to another file is not a removed one: only what is gone overall counts.
    gone = sum(was.values(), Counter()) - sum(now.values(), Counter())
    for name in sorted(was):
        lines = [line for line in was[name] - now.get(name, Counter()) if gone[line]]
        if lines:
            more = f' and {len(lines) - 3} more' if len(lines) > 3 else ''
            yield f'{name}: no longer there: {" / ".join(line[:100] for line in lines[:3])}{more}'


def keyed(items, *keys):
    return {tuple(json.dumps(item.get(key), sort_keys=True) for key in keys): item for item in items}


def lowered_exceptions(before, after):
    name = 'config/security-exceptions.json'
    # A new release or a later review date is a new acceptance.
    keys = ('id', 'package', 'release', 'reviewOn')
    was = keyed(before.json(name).get('exceptions', []), *keys)
    for key, item in keyed(after.json(name).get('exceptions', []), *keys).items():
        if key not in was:
            yield f'{name}: {item.get("id")} accepted for {item.get("release")} until {item.get("reviewOn")}'
    name = '.github/publication-policy.json'
    old, new = before.json(name), after.json(name)
    was = keyed(old.get('allow', []), 'rule', 'path')
    for key, item in keyed(new.get('allow', []), 'rule', 'path').items():
        if key not in was:
            yield f'{name}: exception added for {item.get("rule")} in {item.get("path")}'
    rules = {rule['id']: rule for rule in new.get('rules', [])}
    for rule in old.get('rules', []):
        if rule['id'] not in rules:
            yield f'{name}: rule {rule["id"]} removed'
        elif {**rule, 'message': ''} != {**rules[rule['id']], 'message': ''} \
                and not set(rule['pattern'].split('|')) <= set(rules[rule['id']]['pattern'].split('|')):
            yield f'{name}: rule {rule["id"]} changed'
    forbidden = new.get('forbiddenPaths', [])
    for path in old.get('forbiddenPaths', []):
        # `folder/**` still forbids what a narrower path forbade.
        if path not in forbidden and not any(kept.endswith('/**') and path.startswith(kept[:-2]) for kept in forbidden):
            yield f'{name}: {path} may now be published'
    for path in new.get('allowedPaths', []):
        if path not in old.get('allowedPaths', []):
            yield f'{name}: {path} may now be published'
    if new.get('maxFileBytes', 0) > old.get('maxFileBytes', 0) > 0:
        yield f'{name}: larger files allowed'


def lowered_dependencies(before, after):
    name = 'pnpm-workspace.yaml'

    def age(tree):
        found = re.search(r'^minimumReleaseAge:\s*(\d+)', tree.read(name), re.M)
        return int(found.group(1)) if found else 0

    def listed(tree, key):
        block = re.search(rf'^{key}:[ \t]*(.*(?:\n(?:[ \t]+|-).*)*)', tree.read(name), re.M)
        return set(re.findall(r'[\w@./-]+', re.sub(r'#.*', '', block.group(1)))) - {'-'} if block else set()

    if age(after) < age(before):
        yield f'{name}: new packages are used after {age(after)} minutes instead of {age(before)}'
    for key in ('minimumReleaseAgeExclude', 'onlyBuiltDependencies', 'auditConfig'):
        for item in sorted(listed(after, key) - listed(before, key)):
            yield f'{name}: {item} added to {key}'
    for name in ('.gitleaks.toml', '.cargo/audit.toml', '.trivyignore', '.trivyignore.yaml', '.gitleaksignore', '.github/zizmor.yml', 'zizmor.yml'):
        if before.read(name) != after.read(name):
            yield f'{name}: settings of a security check changed'


def lowered_rights(before, after):
    name = 'services/core-api/tests/integration/role-matrix.json'
    was, now = before.json(name), after.json(name)
    for operation in sorted(set(was) & set(now)):
        added = [role for role in now[operation] if role not in was[operation]]
        if added:
            yield f'{name}: {operation} opened to {", ".join(added)}'


def lowered_coverage(before, after):
    name = 'config/coverage.json'
    was, now = before.json(name), after.json(name)
    floors = now.get('floors', {})
    for component, floor in sorted(was.get('floors', {}).items()):
        if floors.get(component, 0) < floor:
            yield f'{name}: {component} may fall to {floors.get(component, 0)} % of tested lines instead of {floor} %'
    was, now = was.get('changedLines', {}), now.get('changedLines', {})
    if now.get('minimum', 0) < was.get('minimum', 0):
        yield f'{name}: {now.get("minimum", 0)} % of tested changed lines are enough instead of {was["minimum"]} %'
    if was.get('blocking') and not now.get('blocking'):
        yield f'{name}: untested changed lines no longer stop a pull request'


def lowered(base, head=None, root='.'):
    before, after = Tree(base, root), Tree(head, root)
    pairs = changed_files(root, base, head)
    found = [*lowered_tests(before, after, pairs), *lowered_silencers(before, after, pairs),
             *lowered_steps(before, after), *lowered_exceptions(before, after),
             *lowered_dependencies(before, after), *lowered_rights(before, after),
             *lowered_coverage(before, after)]
    if any(old == ITSELF for old, _ in pairs):
        found.append(f'{ITSELF}: this check itself changed')
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--base', default='origin/main')
    parser.add_argument('--head', help='a commit; the working tree when absent')
    args = parser.parse_args()
    found = lowered(args.base, args.head)
    if not found:
        print('No protection lowered.')
        return 0
    print(f'{len(found)} protection(s) lowered, to be accepted by a maintainer:')
    for line in found:
        print(f'- {line}')
    return LOWERED


if __name__ == '__main__':
    sys.exit(main())

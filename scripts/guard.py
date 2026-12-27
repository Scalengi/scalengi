#!/usr/bin/env python3
"""Stop an AI coding assistant before an action that is never right in this repository.

One set of rules, whatever the assistant. An assistant that can call a program
before each action runs `guard.py hook` with the action as JSON on standard input;
the assistant's settings in this repository call it. Anyone can also ask by hand:

    python3 scripts/guard.py hook < action.json
    python3 scripts/guard.py command "git push origin main"
    python3 scripts/guard.py file db/migrations/001-baseline.sql

Exit code 2 and a reason on standard error: refused. 0: nothing to say.

This catches a mistake or a shortcut, not somebody who wants to get around it: a
script or an alias can hide a command. The Git hooks, the CI and the rules of the
main branch on GitHub remain the real locks. Standard library only.
"""
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ('db/migrations/', 'services/identity-api/migrations/')
PUBLIC = ('scalengi/scalengi', 'scalengi/scalengi-modeling')
SEPARATORS = ';&|()\n'
SHELLS = ('sh', 'bash', 'zsh', 'dash')
# Words that come before the program that really runs.
PREFIXES = ('env', 'sudo', 'command', 'exec', 'nohup', 'time', 'timeout', 'xargs',
            'if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{')

HOOKS = ('The Git hooks are never skipped: they run the checks that CI runs again. '
         'Fix what the hook reports, or tell the person why it is wrong.')
MAIN = 'main only changes through a pull request: push a branch and open one.'
TAGS = 'Tags belong to the release workflow, which publishes after an approval: never push, move or delete one.'
RELEASE = 'Releases come from the release workflow only: never create one, delete one or change its files by hand.'
APPROVAL = 'Approving a publication belongs to the person: give them the link of the run.'
VOICE = ('An assistant never writes on GitHub on the person\'s behalf, except the title and description '
         'of a pull request they asked for. Give them the text; they post it.')
MERGED = ('is already on main, so installations have applied it and check its fingerprint. '
          'Add a new migration instead (docs/rules/migrations.md).')


def git(directory, *args):
    # Git gives its hooks variables that name one repository, whatever the directory.
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    try:
        result = subprocess.run(['git', '-C', str(directory), *args], capture_output=True, text=True, timeout=10, env=env)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def same_repository(directory, root):
    """True in the checkout and its worktrees, and when the directory cannot be read."""
    ours = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    theirs = git(directory, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    return not Path(directory).is_dir() or ours == theirs


def split(command):
    """The simple commands of a shell line, each as a list of words."""
    command = command.replace('\\\n', ' ')
    # The body of a here-document is text (a message, a file), not commands.
    command = re.sub(r'<<-?\s*([\'"]?)(\w+)\1([^\n]*)\n.*?(?:^\s*\2\s*$|\Z)', r' \3\n', command, flags=re.S | re.M)
    for text in (command, re.sub(r'(^|\s)#[^\n]*', r'\1', command)):
        lexer = shlex.shlex(text, posix=True, punctuation_chars=SEPARATORS)
        lexer.whitespace, lexer.commenters, lexer.whitespace_split = ' \t\r', '', True
        try:
            words = list(lexer)
            break
        except ValueError:
            continue
    else:
        words = re.sub(f'([{re.escape(SEPARATORS)}])', r' \1 ', command.replace('\n', ';')).split(' ')
    commands, current = [], []
    for word in words:
        if word and all(c in SEPARATORS for c in word):
            commands.append(current)
            current = []
        elif word:
            current.append(word)
    return [c for c in [*commands, current] if c]


def program(words):
    """Drop assignments and wrappers: `CI=1 timeout 60 git push` is `git push`."""
    wrapped = False
    while words:
        name = os.path.basename(words[0])
        if re.match(r'\w+=', words[0]):
            words = words[1:]
        elif name in PREFIXES:
            words, wrapped = words[1:], True
        elif wrapped and re.match(r'-|\d+[smh]?$', words[0]):
            words = words[1:]
        else:
            return [name, *words[1:]]
    return []


def values(args, *names):
    """The values given to an option, as `--name value`, `--name=value` or `-nvalue`."""
    found = []
    for i, arg in enumerate(args):
        if arg in names and i + 1 < len(args):
            found.append(args[i + 1])
        found += [arg[len(n) + 1:] for n in names if arg.startswith(n + '=')]
        found += [arg[2:] for n in names if len(n) == 2 and arg.startswith(n) and arg != n and arg[2] != '=']
    return found


def positional(args, with_value):
    """Arguments that are neither options nor the value of one."""
    kept, skip = [], False
    for arg in args:
        if skip:
            skip = False
        elif arg in with_value:
            skip = True
        elif not arg.startswith('-'):
            kept.append(arg)
    return kept


def check_git(args, directory, root):
    overrides = []
    while args and args[0].startswith('-'):
        if args[0] in ('-C', '-c', '--git-dir', '--work-tree') and len(args) > 1:
            if args[0] == '-C':
                directory = os.path.join(directory, os.path.expanduser(args[1]))
            elif args[0] == '-c':
                overrides.append(args[1])
            args = args[2:]
        else:
            args = args[1:]
    if not args or not same_repository(directory, root):
        return None
    action, args = args[0], args[1:]
    if any(o.lower().startswith('core.hookspath=') for o in overrides):
        return HOOKS
    if action == 'config':
        return check_config(args)
    if action in ('commit', 'push', 'merge', 'rebase', 'am', 'cherry-pick', 'revert'):
        message = False
        for arg in args:
            if arg == '--':
                break
            if not message and (arg.startswith('--no-veri') or action == 'commit' and short_no_verify(arg)):
                return HOOKS
            message = arg in ('-m', '--message', '-F', '--file') or bool(re.fullmatch(r'-[a-zA-Z]*m', arg))
    return check_push(args, directory) if action == 'push' else None


def short_no_verify(arg):
    """-n alone or in a group (-nm, -an), not the text glued to an option (-mnote)."""
    if not re.match(r'-[a-zA-Z]', arg):
        return False
    for letter in arg[1:]:
        if letter == 'n':
            return True
        if letter in 'mFCctuS':
            return False
    return False


def check_config(args):
    names = [i for i, a in enumerate(args) if a.lower() == 'core.hookspath']
    if not names or any(a in ('get', '--get', '--get-all', '--show-origin') for a in args):
        return None
    if any(a in ('unset', '--unset', '--unset-all') for a in args):
        return HOOKS
    value = args[names[0] + 1:names[0] + 2]
    return HOOKS if value and value != ['.githooks'] else None


def check_push(args, directory):
    if any(a in ('--tags', '--follow-tags') for a in args):
        return TAGS
    if any(a in ('--all', '--branches', '--mirror') for a in args):
        return MAIN
    refs = positional(args, ('-o', '--push-option', '--receive-pack', '--exec', '--repo'))[1:]
    if refs[:1] == ['tag']:
        return TAGS
    for ref in refs or ['HEAD']:
        target = ref.lstrip('+').split(':')[-1]
        if target in ('HEAD', '@'):
            target = git(directory, 'rev-parse', '--abbrev-ref', 'HEAD') or ''
        if re.sub(r'^refs/heads/', '', target) == 'main':
            return MAIN
        if target.startswith('refs/tags/') or re.fullmatch(r'v\d+\.\d+\.\d+\S*', target):
            return TAGS
    return None


def check_gh(args, directory, root):
    words = positional(args, ('-R', '--repo'))
    if words[:2] == ['pr', 'merge'] and '--admin' in args:
        return 'Nobody bypasses the required checks of main: wait for them, or fix what they report.'
    if words[:1] == ['api']:
        if 'graphql' in words and any('approveDeployments' in a for a in args):
            return APPROVAL
        path = next((w for w in words[1:] if '/' in w), '').lower()
        methods = [m.upper() for m in values(args, '-X', '--method')]
        fields = any(re.match(r'(-f|-F|--field|--raw-field|--input)', a) for a in args)
        ours = any(f'repos/{name}/' in path for name in PUBLIC) \
            or 'repos/{owner}/{repo}/' in path and same_repository(directory, root)
        if not ours or 'GET' in methods or not (fields or methods):
            return None
        if re.search(r'/(comments|reviews|replies)\b', path):
            return VOICE
        if re.search(r'/(pending_deployments|deployment_protection_rule)\b', path):
            return APPROVAL
        if re.search(r'/git/(refs|tags)\b', path):
            return TAGS
        # The text of a release can still be corrected: PATCH stays open.
        return RELEASE if re.search(r'/releases\b', path) and methods != ['PATCH'] else None
    named = values(args, '-R', '--repo')
    public = named[0].lower().replace('https://github.com/', '') in PUBLIC if named else same_repository(directory, root)
    if words[:1] == ['release'] and words[1:2] and words[1] in ('create', 'new', 'delete', 'delete-asset', 'upload'):
        return RELEASE if public else None
    if words[:2] not in (['pr', 'comment'], ['pr', 'review']) \
            and not (words[:1] == ['issue'] and words[1:2] and words[1] not in ('list', 'view', 'status', 'develop')):
        return None
    return VOICE if public else None


def check_docker(args):
    if 'prune' in args and ('volume' in args[:1] or 'system' in args[:1] and '--volumes' in args):
        return ('This deletes the databases of every stopped instance on the machine. '
                'Name the volumes of your own test project instead.')
    if args[:1] == ['compose'] and 'down' in args:
        project = any(a in ('-p', '--project-name') or a.startswith('--project-name=') for a in args)
        if any(a == '--volumes' or re.fullmatch(r'-[a-z]*v[a-z]*', a) for a in args[args.index('down'):]) and not project:
            return ('This deletes the database of the default instance, which may hold somebody\'s data. '
                    'Name your own test project with -p.')
    return None


def check_command(command, directory=None, root=ROOT):
    """The reason to refuse a shell command, or None."""
    directory = str(directory or root)
    for words in split(command):
        words = program(words)
        if not words:
            continue
        name, args = words[0], words[1:]
        reason = None
        if name == 'cd' and args:
            directory = os.path.join(directory, os.path.expanduser(args[-1]))
        elif name in SHELLS:
            script = next((args[i + 1] for i, a in enumerate(args[:-1]) if re.fullmatch(r'-[a-z]*c', a)), None)
            reason = check_command(script, directory, root) if script else None
        elif name == 'git':
            reason = check_git(args, directory, root)
        elif name == 'gh':
            reason = check_gh(args, directory, root)
        elif name == 'docker':
            reason = check_docker(args)
        if reason:
            return reason
    return None


def check_file(path, directory=None, root=ROOT):
    """The reason to refuse a change to a file, or None."""
    path = Path(directory or root, os.path.expanduser(path)).resolve()
    top = git(path.parent, 'rev-parse', '--show-toplevel') if path.parent.is_dir() else None
    if not top or not same_repository(top, root):
        return None
    name = path.relative_to(Path(top).resolve()).as_posix()
    if name.startswith(MIGRATIONS) and name.endswith('.sql') and git(top, 'cat-file', '-e', f'origin/main:{name}') is not None:
        return f'{name} {MERGED}'
    return None


def patched_files(text):
    """The files that a patch changes, creates, moves or deletes, in either usual format."""
    named = re.findall(r'^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$', text, re.M)
    for pair in re.findall(r'^--- ([^\t\n]+).*\n\+\+\+ ([^\t\n]+)', text, re.M):
        for name in pair:
            named += [name, re.sub(r'^[ab]/', '', name)]
    return named


def check_action(action, root=ROOT):
    given = action.get('tool_input') or action
    directory = action.get('cwd') or root
    command = given.get('command')
    if isinstance(command, list):
        command = shlex.join(map(str, command))
    if isinstance(command, str):
        reason = next(filter(None, (check_file(name, directory, root) for name in patched_files(command))), None)
        # A patch alone is text to write in files, not commands to run.
        patch = command.lstrip().startswith('*** Begin Patch')
        return reason or (None if patch else check_command(command, directory, root))
    path = given.get('file_path') or given.get('notebook_path')
    return check_file(path, directory, root) if path else None


def main(args):
    if args == ['hook']:
        reason = check_action(json.load(sys.stdin))
    elif len(args) == 2 and args[0] in ('command', 'file'):
        reason = (check_command if args[0] == 'command' else check_file)(args[1], os.getcwd())
    else:
        print(__doc__, file=sys.stderr)
        return 1
    if reason:
        print(f'Refused by scripts/guard.py. {reason}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

#!/usr/bin/env python3
"""Run the PostgreSQL integration tests and the browser checks against a disposable database.

Usage: python3 scripts/test-workspace.py [recipe flag]

  (no flag)        every integration test file (with Telemetry), or --base without it
  --base           integration tests of the base platform, one Core process
  --base-browser   two users and tabs, then the navigation and editor check
  --browser        the editor chain: modeling, appearance, notations, export, settings…
  --all-browser    every browser check above and below, once each, with --shard=1/3 one
                   third of them; failures listed (this is what CI runs, in parallel)
  --recipes        every feature check listed in RECIPES, one process each; failures listed
  --<name>-browser one feature check, for example --role-gating-browser (see BROWSER)
  --only <file>    one integration file, for example --only workspace
  --core-edition, --core-browser   the open core build (SCALENGI_CORE_API_BINARY)
  --gateway        Telemetry as its own service behind the Core gateway

CI provisions its own isolated Compose project: see docs/foundations/running-workspace.md.
"""
import os
import subprocess
import sys
from pathlib import Path

HAS_TELEMETRY = Path('services/extensions/telemetry/Cargo.toml').is_file()
# scripts/coverage.py builds instrumented servers in a directory of their own.
CORE_BINARY = os.environ.get('CARGO_TARGET_DIR', 'target') + '/debug/scalengi-core-api'
FULL_BINARY = 'services/extensions/telemetry/target/debug/scalengi-full-api'
TELEMETRY_BINARY = 'services/extensions/telemetry/target/debug/scalengi-telemetry'
VITEST = ['pnpm', '--filter', '@scalengi/core-api', 'exec', 'vitest', 'run', '--maxWorkers=2',
          # Integration tests hit a real server and database: shared CI runners are
          # three to five times slower than a laptop.
          '--testTimeout=30000']

# Feature checks run alone, with what each proves. They run the base platform (no Telemetry).
BROWSER = {
    'bpmn': ('bpmn-guidance.mjs', 'BPMN lanes and modeling guidance'),
    'contextual-ui': ('compact-overlays.mjs', 'compact overlays, then the compact inspector'),
    'ux-v1': ('ux-ui-v1.mjs', 'navigation, minimap, account menu, dark and phone widths'),
    'languages': ('languages.mjs', 'interface languages'),
    'content-languages': ('content-languages.mjs', 'names and texts read and entered in several languages'),
    'access-roles': ('access-roles.mjs', 'access roles and their levels'),
    'admin-permissions': ('admin-permissions.mjs', 'fine-grained administration rights'),
    'unsaved-changes': ('unsaved-changes.mjs', 'save on demand and the unsaved-changes question'),
    'leave-editor': ('leave-editor.mjs', 'leaving a diagram while it saves: link, back button, stopped server'),
    'role-gating': ('role-gating.mjs', 'what each role sees in the navigation'),
    'view-as': ('view-as.mjs', 'an administrator views as a role or a function'),
    'inventory': ('inventory-list.mjs', 'inventory lists: sort, filters, views, bulk edit'),
    'inventory-attributes': ('inventory-attributes.mjs', 'typed fields, attribute groups, save bar'),
    'pseudo': ('pseudo-locale.mjs', 'pseudo-locale: no hard-coded text, long strings'),
    'catalog-cards': ('catalog-cards.mjs', 'catalog cards and diagram deletion rights'),
    'responsibility-mode': ('responsibility-mode.mjs', 'responsibilities by function, user or both'),
    'web-resilience': ('web-resilience.mjs', 'member changes in click order, deferred failures'),
    'catalog-rows': ('catalog-rows.mjs', 'category rows, sub-diagram bands, cards or list'),
    'hierarchy-import': ('hierarchy-import.mjs', 'process map imported from a spreadsheet'),
    'odata-feed': ('odata-feed.mjs', 'OData feed blocks and tokens, read like a BI tool'),
    'odata': ('odata-source.mjs', 'an OData service feeds an inventory'),
    'org-creation': ('org-creation.mjs', 'three starting contents at organization creation'),
    'metamodel-layers': ('metamodel-layers.mjs', 'metamodel layers: create, rename, order, delete'),
    'metamodel-relations': ('metamodel-relations.mjs', 'relations read in both directions, their rules and links'),
    'branding': ('branding.mjs', 'instance name, icon and logo'),
    'notifications': ('notifications.mjs', 'bell, panel and update status'),
    'catalog-entries': ('catalog-entries.mjs', 'catalog entries without a diagram'),
    'category-rights': ('category-rights.mjs', 'rights on one category'),
    'function-tree': ('function-tree.mjs', 'business functions as a tree'),
    'audit-log': ('audit-log.mjs', 'audit log: worded actions, filters, retention'),
    'presentation': ('presentation-links.mjs', 'presentation cards and linked diagrams'),
    'external-links': ('external-links.mjs', 'external links of an element, read and presented'),
    'copy-paste': ('copy-paste.mjs', 'copy, paste, duplicate and cut, also between diagrams'),
    'access-escalation': ('access-escalation.mjs', 'no right gained by a side door'),
    'access-levels-circuit': ('access-levels-circuit.mjs', 'approval circuit and access levels'),
    'published-reading': ('published-reading.mjs', 'readers read the published version'),
    'validator-notifications': ('validator-notifications.mjs', 'validator notifications, named history'),
    'accounts-sso': ('accounts-sso.mjs', 'accounts, forced password change, single sign-on'),
    'catalog-scopes': ('catalog-scopes.mjs', 'inventory scopes of a catalog, listed for its members'),
    'inventory-rights': ('inventory-rights.mjs', 'inventory edit shares and conversions'),
    'audit-details': ('audit-details.mjs', 'audit details, refusals, labels'),
    'rights-and-feeds': ('rights-and-feeds.mjs', 'role caps, category badge, settings tabs'),
    'interface-finishes': ('interface-finishes.mjs', 'feedback columns, forbidden page, import'),
    'demo-statuses': ('demo-statuses.mjs', 'published demonstration, version to approve'),
}
# Checks of the editor chain and the Telemetry extension, also runnable alone (full build).
EDITOR = {
    'ux': 'core-modeling-ux.mjs', 'modeling': 'modeling.mjs', 'appearance': 'modeling-appearance.mjs',
    'notations': 'modeling-notations.mjs', 'export': 'export-formats.mjs', 'p1': 'p1-modeling.mjs',
    'paths': 'process-paths.mjs', 'settings': 'settings.mjs', 'feedback': 'feedback.mjs',
    'feedback-list': 'feedback-list.mjs', 'variables': 'variables.mjs', 'telemetry': 'telemetry.mjs',
    'ingestion': 'ingestion.mjs',
}
# --browser: modeling.mjs first, then these, in order; the last three need Telemetry.
BROWSER_CHAIN = ['core-modeling-ux.mjs', 'modeling-appearance.mjs', 'modeling-notations.mjs',
                 'export-formats.mjs', 'p1-modeling.mjs', 'process-paths.mjs', 'variables.mjs',
                 'telemetry.mjs', 'ingestion.mjs', 'settings.mjs', 'feedback.mjs', 'feedback-list.mjs',
                 'ux-ui-v1.mjs']
TELEMETRY_CHECKS = {'variables.mjs', 'telemetry.mjs', 'ingestion.mjs'}
# --recipes: the feature checks that the integration and browser chains do not already run.
RECIPES = [name for name in BROWSER if name != 'ux-v1']
# Seconds on a CI runner of the long checks, to share them out evenly; the others take about 7.
SECONDS = {'modeling-notations.mjs': 129, 'modeling.mjs': 102, 'inventory-attributes.mjs': 36,
           'role-gating.mjs': 29, 'pseudo-locale.mjs': 26, 'export-formats.mjs': 25, 'two-users.mjs': 8,
           'presentation-links.mjs': 20, 'ux-ui-v1.mjs': 18, 'inventory-list.mjs': 17,
           'odata-source.mjs': 15, 'responsibility-mode.mjs': 13, 'odata-feed.mjs': 11}
INTEGRATION = Path('services/core-api/tests/integration')
# Every integration file runs with --base, so a new one is never forgotten. The only
# exceptions are listed here, each with where it runs instead.
NOT_IN_BASE = {
    'core-edition': 'the open core build, --core-edition',
    'telemetry': 'the Telemetry extension', 'telemetry-history': 'the Telemetry extension',
    'telemetry-bindings': 'the Telemetry extension', 'ingestion': 'the Telemetry extension',
}
CORE_FILES = ['core-edition', 'workspace', 'access-roles', 'modeling', 'collaboration', 'versions',
              'responsibilities', 'concurrency', 'notifications', 'audit']
EXTENSION_ONLY = ['--gateway', '--archive-only', '--telemetry-history-only', '--ingestion-browser',
                  '--telemetry-browser', '--variables-browser']


def flag(name):
    return f'--{name}' in sys.argv


def node(script):
    coverage = ['--import', './scripts/browser-coverage.mjs'] if os.environ.get('SCALENGI_COVERAGE') else []
    return ['node', *coverage, f'tests/e2e/{script}']


def shard(scripts):
    """The part of the scripts that --shard=<part>/<parts> runs; all of them without it."""
    asked = next((option.removeprefix('--shard=') for option in sys.argv if option.startswith('--shard=')), '1/1')
    part, parts = (int(number) for number in asked.split('/'))
    if not 1 <= part <= parts:
        raise SystemExit('--shard takes <part>/<parts>, for example --shard=1/3')
    # The longest first, each to the part that has the least to do.
    shares = [[] for _ in range(parts)]
    for script in sorted(scripts, key=lambda name: (-SECONDS.get(name, 7), name)):
        min(shares, key=lambda share: sum(SECONDS.get(name, 7) for name in share)).append(script)
    return shares[part - 1]


def all_browser():
    """Every browser check of the base platform, once."""
    scripts = ['two-users.mjs', 'compact-inspector.mjs', 'modeling.mjs', *BROWSER_CHAIN,
               *(BROWSER[name][0] for name in RECIPES)]
    return [script for script in dict.fromkeys(scripts) if script not in TELEMETRY_CHECKS]


def base_files():
    return [name for name in sorted(path.name.removesuffix('.test.ts') for path in INTEGRATION.glob('*.test.ts'))
            if name not in NOT_IN_BASE]


def integration(files):
    return VITEST + [f'tests/integration/{name}.test.ts' for name in files]


def environment():
    """Test database URLs and a clean recipe scope; refuses anything but the test server."""
    if not Path('.tools/postgres.env').is_file():
        raise SystemExit('Run python3 scripts/prepare-database.py and start the isolated test database first '
                         '(docs/foundations/running-workspace.md)')
    values = dict(line.split('=', 1) for line in Path('.tools/postgres.env').read_text().splitlines() if '=' in line)
    env = dict(os.environ)
    # Recipe scope is explicit; do not inherit flags from a previous shell invocation.
    for name in ['SCALENGI_CORE_EDITION', 'SCALENGI_BASE_EDITION']:
        env.pop(name, None)
    port = env.get('SCALENGI_DB_PORT', '5458')
    if port != '5458':
        raise SystemExit('Workspace recipes require isolated PostgreSQL port 5458; development is refused')
    # Parallel work with its own migrations uses a separate database on the same server
    # (SCALENGI_TEST_DATABASE); a binary refuses an applied migration it does not know.
    database = env.get('SCALENGI_TEST_DATABASE', 'scalengi')
    if not database.replace('_', '').isalnum():
        raise SystemExit('SCALENGI_TEST_DATABASE must be a plain database name')
    env['TEST_DATABASE_URL'] = f"postgresql://scalengi_app:{values['SCALENGI_APP_PASSWORD']}@127.0.0.1:{port}/{database}"
    env['TEST_ADMIN_DATABASE_URL'] = (f"postgresql://scalengi_migrator:{values['SCALENGI_DB_PASSWORD']}"
                                      f"@127.0.0.1:{port}/{database}")
    return env


def choose_build(env):
    """Base platform, gateway pair, open core or full build with Telemetry (ADR 0031)."""
    core = flag('core-edition') or flag('core-browser')
    base = flag('base') or flag('base-browser') or flag('all-browser') or any(flag(f'{name}-browser') for name in BROWSER)
    if base or (not HAS_TELEMETRY and not core):
        # Base platform: inventories, feedback and the rest, but no Telemetry service.
        env['SCALENGI_BASE_EDITION'] = '1'
        env['SCALENGI_CORE_API_BINARY'] = str(Path(CORE_BINARY).resolve())
        env.pop('SCALENGI_TELEMETRY_SERVICE_BINARY', None)
    elif flag('gateway'):
        # A Core without Telemetry, and Telemetry as its own service behind the gateway,
        # under its own SQL principal. Build both binaries first.
        env['SCALENGI_CORE_API_BINARY'] = str(Path(CORE_BINARY).resolve())
        env['SCALENGI_TELEMETRY_SERVICE_BINARY'] = str(Path(TELEMETRY_BINARY).resolve())
        env['TEST_TELEMETRY_DATABASE_URL'] = subprocess.run(
            ['node', 'services/core-api/tools/telemetry-service-role.mjs'],
            env=env, check=True, capture_output=True, text=True).stdout.strip()
    elif not core:
        env.setdefault('SCALENGI_CORE_API_BINARY', str(Path(FULL_BINARY).resolve()))


def main_command(env):
    """The recipe's first command; follow-up checks are added by follow_ups()."""
    for name, (script, _) in BROWSER.items():
        if flag(f'{name}-browser'):
            return node(script)
    if flag('only'):
        return VITEST + [f"tests/integration/{sys.argv[sys.argv.index('--only') + 1]}.test.ts"]
    if flag('base'):
        return integration(base_files())
    if flag('base-browser'):
        return node('two-users.mjs')
    if flag('core-edition') or flag('core-browser'):
        # Build with `cargo build --no-default-features` into its own target directory.
        if not env.get('SCALENGI_CORE_API_BINARY'):
            raise SystemExit('The open core recipes require SCALENGI_CORE_API_BINARY (cargo build '
                             '--no-default-features) and, for the browser, pnpm --filter @scalengi/web build:core')
        env['SCALENGI_CORE_EDITION'] = '1'
        return integration(CORE_FILES) if flag('core-edition') else node('core-edition.mjs')
    for name, script in EDITOR.items():
        if flag(f'{name}-browser'):
            return node(script)
    if flag('archive-only'):
        return ['node', 'services/core-api/tests/telemetry-archive.mjs']
    if flag('telemetry-history-only'):
        return integration(['telemetry-history', 'telemetry', 'telemetry-bindings', 'ingestion'])
    if flag('feedback-only'):
        return integration(['feedback'])
    if flag('feedback-benchmark'):
        return ['node', 'services/core-api/tests/performance/feedback.mjs']
    if flag('benchmark'):
        return ['node', 'services/core-api/tests/performance/collaboration.mjs'] + (['--smoke'] if flag('smoke') else [])
    if flag('browser'):
        return node('modeling.mjs')
    if flag('gateway'):
        # Any Core delivers any pending extension event; the outage suite needs its events
        # left alone, so it runs afterwards.
        return VITEST + ['tests/integration', '--exclude', 'tests/integration/telemetry-bindings.test.ts']
    return ['pnpm', '--filter', '@scalengi/core-api', 'test:integration']


def follow_ups():
    if flag('browser'):
        return [node(script) for script in BROWSER_CHAIN if HAS_TELEMETRY or script not in TELEMETRY_CHECKS]
    if flag('base-browser'):
        return [node('ux-ui-v1.mjs')]
    if flag('contextual-ui-browser'):
        return [node('compact-inspector.mjs')]
    if flag('gateway'):
        return [integration(['telemetry-bindings'])]
    return []


def main():
    if not HAS_TELEMETRY:
        if any(option in sys.argv for option in EXTENSION_ONLY):
            raise SystemExit('This recipe requires the separately distributed Telemetry extension')
        if len(sys.argv) == 1:
            sys.argv.append('--base')
    if flag('recipes'):
        failed = [name for name in RECIPES if subprocess.call([sys.executable, __file__, f'--{name}-browser']) != 0]
        if failed:
            raise SystemExit('Failed recipes: ' + ', '.join(failed))
        print(f'{len(RECIPES)} feature recipes passed')
        return 0
    if flag('gateway') and (flag('base') or flag('base-browser') or any(flag(f'{n}-browser') for n in BROWSER)):
        raise SystemExit('--gateway is a distinct extension recipe')
    env = environment()
    choose_build(env)
    if flag('all-browser'):
        scripts = shard(all_browser())
        failed = [script for script in scripts if subprocess.call(node(script), env=env) != 0]
        if failed:
            raise SystemExit('Failed browser checks: ' + ', '.join(failed))
        print(f'{len(scripts)} browser checks passed')
        return 0
    command = main_command(env)
    if command[-1] == 'test:integration' or flag('base') or flag('core-edition'):
        subprocess.run(['node', 'services/core-api/tools/test-migrations.mjs'], env=env, check=True)
        # Files run two at a time: their cleanup must not cross the sealing of the audit log.
        subprocess.run(['node', 'services/core-api/tools/guard-test-cleanup.mjs'], env=env, check=True)
    for step in [command] + follow_ups():
        result = subprocess.call(step, env=env)
        if result != 0:
            return result
    return 0


if __name__ == '__main__':
    sys.exit(main())

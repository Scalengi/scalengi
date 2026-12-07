# Navigation for a developer or an LLM

Read AGENTS.md, then START_HERE.md. Do not load architecture.md in full for a local change; read its relevant section once the domain is identified. Security instructions remain mandatory.

```sh
python3 scripts/repo.py list
python3 scripts/repo.py show inventory
python3 scripts/repo.py find restore
python3 scripts/repo.py check
```

The `show` output gives the responsibility, documentation contract, keywords, allowed dependencies and paths. Then search for a symbol with `rg` **within those paths**, and read the file and its tests; widen only if a dependency justifies it. The map reads no secret, walks no former repository and stores no copy of the code. It is not a content search engine: `find` searches the metadata, not every file.

`config/repository-map.json` is the single source of entry points and domains. Every new code area must be added to the map with its public contract and tests. A `planned` entry describes a future responsibility, not an existing component. Mandatory local references are checked in CI.

To prepare a task: domain, public contract, targeted implementation, relevant tests, ADR if needed. Keep durable decisions in the ADR or the local document and the commands in the validation criteria; do not pile a conversation narrative into AGENTS.

To measure effectiveness: compare the same set of tasks before and after, noting searches, files opened, bytes read and time. The capped output of `find` reduces the initial volume; it does not prove a percentage of token savings or better model accuracy.

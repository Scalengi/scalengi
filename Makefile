.PHONY: check test setup secrets release-check
check:
	python3 scripts/check-migrations.py
	python3 scripts/check-version.py
	python3 scripts/repo.py check
	python3 scripts/control.py
	python3 -m unittest discover -s tests/pipeline -v
test: check
setup:
	bash scripts/install-gitleaks.sh
	bash scripts/install-actionlint.sh
	git config core.hooksPath .githooks
secrets:
	PATH="$(CURDIR)/.tools:$$PATH" gitleaks git --redact --config .gitleaks.toml
	python3 scripts/check-ingestion-secrets.py
release-check:
	python3 scripts/repo.py check
	python3 scripts/control.py --release
	node scripts/third-party-notices.mjs --check

map:
	python3 scripts/repo.py list

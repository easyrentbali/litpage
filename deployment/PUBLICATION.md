# Fork migration verification

The native web files match the installed trial byte-for-byte at migration. The standalone offline production build/typecheck passed, 28 Python regressions passed, and 17 native importer/view/layout regressions passed with the transplanted tooling. No live app/data/routing change was made. No server was started for verification.

The fork retains the complete original MIT source history and records the previous implementation commit IDs in `fork-source.json`. Original x-dashboard commits are preserved as historical provenance; future Litpage source changes belong in this repository. Native app source is authoritative; legacy overlay patches are retained only as provenance. Current local branch `main` publishes to `easyrentbali/litpage:main` with a non-force push. The publication source commit is available from Git history rather than a self-referential file.

Sensitive deployment settings, imported source data, SQLite/files/checkpoints, private receipts, profiles, caches and dependency trees are excluded. Actions are disabled at the fork; retained CI/stale definitions are manual-only and the upstream deploy definition is a non-executable reference. There is no new deployment or hosted acceptance claim: the running trial was checked for exact native source equivalence.

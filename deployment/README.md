# Easy Rent Litpage deployment and Notion tooling

This folder owns the maintained import, repair, backup and deployment tools for **easyrentbali/litpage**. Application changes are native source in `apps/web/src`, not an overlay applied at runtime. Upstream MIT license/history are preserved. `README.legacy.md` and `patches/` document the original implementation and installed trial; they are historical references, not another required repository.

## Build and deploy

From this repository root, `docker build -t litpage:local .` builds the complete native fork using the pinned pnpm lockfile. Alternatively `python3 deployment/build_patched.py --source . --tag litpage:local --log /tmp/litpage-build.log` reuses the reviewed dependency image already present on it03 and builds the current native files offline. It retains images before/after mutable-tag moves. The historical helper filename remains compatible; it does not apply patches over the fork.

Copy `deployment/compose.example.json` to a private operator directory or run it here after creating a private `deployment/.env`; adjust its build context if moved. Use `docker compose -f deployment/compose.example.json up -d --build`. Never commit `.env`, provider tokens, credentials, SQLite data, source export archives, import checkpoints, profiles or backups. The old `compose.it03.reference.json` and `deployment-manifest.json` record the installed trial image; they are not a request to redeploy or change data.

All Python-native Docker tools use `deployment/bin/docker`. Standard Docker is the default. On the existing it03 rootless runtime set `LITPAGE_DOCKER_COMMAND=/home/it03/.paseo/worktrees/1b5kynja/admiring-walrus/infrastructure/deploy/accounting-trial/bin/docker` for that operator invocation only. This selects an existing host runtime; the fork has no Python/source dependency on the accounting repository. Other hosts can supply their own Docker wrapper.

## Imports, repair and recovery

`notion_clean_zip.py` retains HTML/Markdown/CSV data while excluding attachments above the selected limit. `notion_prepare.py` validates source identities and manifests. `notion_pipeline.py` defaults to dry-run and requires an explicit archive/work directory, existing volume, owner email and HTTPS origin; `--apply` makes a consistent backup before applying. Use isolated recovered data for native lifecycle tests, never the live volume. Mount this directory read-only as `/importer` inside the reviewed Litpage image for native scripts. No app/test server is started by the native tools.

The pipeline includes typed/color metadata, native bodies, export-backed linked views, private previews, idempotent checkpoints and independent reconciliation. Repairs compare original fields/versions and preserve user-edited/commented content. The hidden source UUID property preserves exact exported view membership despite duplicate/renamed titles. These views preserve an exported membership snapshot; unexported dynamic filters/history/permissions are not invented and new rows do not automatically join them. Use All records or configure native filters as needed. `notion_backup.mjs` snapshots SQLite/files/checkpoints together; `notion_verify.mjs` independently verifies a recovered copy.

`notion_capture.py --env-file <private-file>` optionally captures authorized read-only Notion metadata. The local data-only environment parser lives here. `cloudflare_route.py` is the narrowly scoped it03 preserving tunnel extension; it requires an explicit `LITPAGE_TUNNEL_RECEIPT` and validates the existing host/account/tunnel identities. It is not a general tunnel provisioner; never run it for another deployment without reviewing those fixed identities. The minimal API client contains no accounting provisioning or Access-removal operations.

## Verification and provenance

Run `PYTHONPATH=deployment python3 -m unittest discover -s deployment/tests -p 'test_*.py'`. Native `.mjs` suites mount `deployment` as `/importer` in the pinned image; lifecycle suites require an isolated recovered database. Hosted TesterArmy suites attach to an already authenticated named browser and HTTPS deployment; no local server is started. `tests/e2e.config.ts` documents the native CDP parameters. Close owned browser sessions and verify cleanup after each run.

`fork-source.json` maps the published native files and transplanted tooling to their original immutable implementation commits and installed image. No data migration, route change or production promotion is implied by moving repository ownership. Future Litpage changes belong in this fork. The previous x-dashboard commits remain history; do not delete unrelated source or recovery material.

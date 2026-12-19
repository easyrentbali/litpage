# Litpage trial on it03

Production container with a reviewed List alignment patch over upstream `litmers-dev/litpage` at `e4b70e01a70f1625a84e8ea7557aa66d2ef007bf` (MIT). This trial uses the existing rootless Docker runtime through `../accounting-trial/bin/docker`, with its own project, app, volume and loopback port 18301. No accounting routes or volumes are changed.

## Run

From the repository root, after building the pinned upstream checkout:

```sh
infrastructure/deploy/accounting-trial/bin/docker compose -f infrastructure/deploy/litpage-trial/compose.json up -d
```

Runtime configuration is private at `/home/it03/.local/state/litpage-trial/deployment.env` (0600). Login settings are also stored as `LITPAGE_PUBLIC_URL`, `LITPAGE_ADMIN_EMAIL` and `LITPAGE_ADMIN_PASSWORD` in `/home/it03/.env.deployment` (0600), as requested. The initial `admin.private.json` in the private runtime directory remains a matching recovery copy. The provider key is read from the existing Codex Sub2API configuration, never committed. Both AI model settings select `gpt-6-luna`. No email delivery is configured.

## HTTPS

Permanent host: **https://litpage-trial.easyrentbali.com**. It uses the existing healthy `it03-accounting-trial` named tunnel and its enabled `accounting-trial-tunnel.service`. `cloudflare_route.py` adds only Litpage’s loopback 18301 route and CNAME, preserving every existing ingress rule and the 404 catch-all. The exact tunnel/account/zone are read from the established private receipt and verified before mutation; conflicting DNS/routes abort. No Access policies or other hostnames are changed. Native Litpage login remains enabled. Do not use the original three-host accounting provisioner for routine tunnel maintenance; after an intentional reconstruction, reapply this preserving extension before returning Litpage to service.

The earlier trycloudflare URL is retired and its owned transient service stopped. The stable hostname remains the same across connector restarts; actual host reboot acceptance is not claimed. App public URL and allowed origin point at the stable hostname.

## Import and recovery

The complete user-supplied Notion archive has been imported through the bounded native-image adapter, because the standard uploader cannot preserve this 607 MB export’s generic attachments and folder conventions. The source archive is retained privately with SHA256 `78c21c7889417bf959c32382ab5716ce933fe8962f3338fcbf66fc834355bec4`.

The import contains 514 original-file entries (513 unique binaries), 339 rendered Markdown documents, five source databases, 266 rows and 2,056 exact exported cell values. Filtered/all CSV pairs share a database; all original CSV files remain downloadable. Original CSV values remain available byte-for-byte. Native enrichment uses an authorized Notion metadata snapshot and reports differences between that snapshot and the older export. Original view definitions, history and permissions are unavailable and are not reconstructed. One pair of indistinguishable exported rows retains both distinct Markdown identities, assigned in export order.

Open the import at https://litpage-trial.easyrentbali.com/easyrentdocs8705/b6786d560245535b93d70fbec06dc81c. Its original-files index retains every source path, byte count, SHA256 and owner-private download. All imported Markdown pages reach the private root. The export itself references 25 files not included in its ZIP; labels remain readable, exact links remain in original Markdown downloads, and the root displays this source gap. These are not discarded archive entries.

`notion_prepare.py` validates paths, original hashes, database-row associations and source identity. `notion_import.mjs` runs with network disabled in the pinned image and uses native parsers, file storage and permission-checked transactions. It checkpoints file IDs/hashes, reads back uncertain stores, persists its plan, and uses a stable atomic operation ID. It refuses to overwrite unrelated source IDs. `notion_verify.mjs` independently reconciles every original hash, Markdown identity, database row/cell, private-file flag, ancestry and local link against the live SQLite data. Replays inspect the existing source root rather than importing it again.

Private source/prepared files, full rehearsal, backup receipts and QA selections live under `/home/it03/.local/state/litpage-trial/imports/gmnh5h6pf/`. Checkpoints and plans are per-target inside `/data/import-operations/<sourceHash>/`; never copy a rehearsal checkpoint into the live volume. Imported original files are owner-private, including images and archives. Do not pass private source contents to AI for acceptance testing.

Keep SQLite, uploaded files and import-operation checkpoints together. Before an authorized new import, capture a consistent database backup and files/checkpoints archives and verify recovery. Never use `down -v` for maintenance or replay an uncertain source operation.

## Verification

`ai-smoke.mjs` is executed inside the production app through `docker exec -i ... node --input-type=module` and exercises Litpage’s actual provider adapter with a short synthetic prompt. Logs and API reports must exclude keys, passwords, cookies and imported private content. Close the task-owned browser session after verification. Deployment provenance and current acceptance are recorded under `.planning/2026-12-16-litpage-trial/`.

### Hosted regression replay

The TesterArmy config in `tests/e2e.config.ts` attaches to an already authenticated, task-owned agent-browser CDP endpoint. It never starts an application server or submits another AI request. Supply `LITPAGE_CDP` (loopback HTTP origin), `LITPAGE_BASE_URL` (hosted HTTPS origin), `LITPAGE_BROWSER_SESSION`, `LITPAGE_FIXTURE_RECEIPT` (the synthetic fixture IDs), and the correct `AGENT_BROWSER_SOCKET_DIR`. MCP and terminal clients can choose different socket directories when XDG_RUNTIME_DIR differs; inspect the named session rather than assuming a missing session means it must be recreated.

The current host has terminal socket defaults under `/run/user/1000/agent-browser`, while the configured MCP browser uses `/home/it03/.agent-browser`. The hosted script reuses the latter explicitly. Close only sessions this task created in each directory.

### Current limitations

The production dependency audit reports two high advisories in upstream `ws` and transitive `dompurify`, plus seven moderate and two low advisories. These are dependency advisories, not demonstrated exploits in this deployment. They remain unresolved in this pinned trial; the full audit is in the task evidence. The full supplied export is now present with owner-private imported root and original files; source-gap and semantic limitations above remain explicit.


## Repeatable native import and fidelity repair (1.2.0)

Run from this checkout. The command defaults to planning only; add `--apply` for a checkpointed import/repair with a fresh consistent SQLite/files/checkpoints backup. It verifies the existing volume before mounting it, uses the immutable production image without network access, and never starts a server. Give each new archive its own private operation directory. Reusing the same source resumes its stable operation; it never replaces the root or recreates existing source pages.

```sh
python3 infrastructure/deploy/litpage-trial/notion_pipeline.py \
  --work-dir /home/it03/.local/state/litpage-trial/imports/gmnh5h6pf \
  --volume litpage-trial_litpage-data \
  --base-url https://litpage-trial.easyrentbali.com \
  --owner-email litpage-admin@team.easyrentbali.com
```

For a new source add `--archive /absolute/path/export.zip`. Add `--capture --env-file /home/it03/.env` to capture read-only Notion metadata using the existing NOTION_TOKEN. The maintained capture command caches and paginates metadata with a bounded request budget; later runs use the offline snapshot. `--reference-dir` can select another saved snapshot. Do not commit the archive, prepared data, snapshots, full logs or reports: they contain private source content. A new operation needs an existing initialized owner/workspace and target volume. No extra AI calls are made.

The private `pipeline-report.private.json` records each stage, its counts and unresolved fidelity gaps. Review this report after every import. Source ZIP bytes and the offline metadata snapshot are distinct references: this import uses 17 updated multi-select values and nine order-only differences from the newer metadata snapshot while retaining every original CSV. The runner reports these differences explicitly.

`notion_fidelity.mjs` restores all five source schemas: 22 mapped properties, 63 exact colored options and nine status groups. Dates support time/ranges; files use private local downloads. The original Notion created timestamp is a date property because Litpage audit authorship is immutable. Native unique IDs use a new auto-ID field with the old text field retained as hidden provenance; native guards reserve subsequent IDs. Assignee is genuinely a source multi-select, not a fabricated Litpage user.

`notion_bodies.mjs` restores native rich text/colors, headings, checkboxes, tables/header settings, columns/widths, callout icons, media, page links and synced blocks. It only replaces unchanged source-owned body blocks. User changes and comment-bearing blocks are preserved; missing/empty source responses keep exported Markdown. IDs are stable and permission/version checks run through native transactions, including a check inside the write transaction. An interrupted commit is reconciled using its transaction receipt before replay.

Current fidelity: 323 of 339 document bodies use native API reconstruction (11,012 blocks). Sixteen retain original Markdown: 11 unavailable API containers, three empty API bodies with nonempty exported content, and two PDF mappings not provable from the supplied source. All 136 source images in eligible pages use local originals/compatible previews. Source-only page links remain explicit Notion bookmarks. The original 25 absent repository-file references remain documented. Notion APIs/exports do not expose original view layouts, view filters, history or permissions; no perfect visual/behavior parity claim is made. User-created List grouping and the new database/row remain intact.

The full pipeline replay passed with zero property/body operations and no duplicate import. Reusable hosted `fidelity.e2e.ts` verifies 12 cases: actual colored native chips/options, the preserved grouped List, seven native body surfaces, JPEG decode and anonymous denial. The full-source and synthetic regressions remain available. Test sources mount isolated recovered data for lifecycle mutations; never run those lifecycle tests against the live volume.


## Clean HTML/Markdown exports and List alignment (1.3.0)

Two private source-derived ZIPs are available in `/home/it03/Downloads/`:

- `Notion - Clean HTML Export - 1 MB attachments.zip`: source nw5m77sta; 690 retained source files, 121 oversized attachment exclusions.
- `Notion - Clean Markdown Export - 1 MB attachments.zip`: source 64xxddmwb; 767 retained source files, the same 121 exclusions.

The cleanup policy retains every `.html`, `.md` and `.csv` page/data file and omits all other attachments larger than **1,000,000 bytes**. The cutoff is strict: exactly 1,000,000 bytes is retained. Each ZIP includes `_notion_cleanup_report.json` listing excluded source paths/sizes/CRCs and retained SHA256 values. Source folder names, links and retained bytes are unchanged, so links to omitted attachments retain readable labels but their files are intentionally absent. The ZIPs contain private business documents: download them through local access, not a public/static site.

```sh
python3 infrastructure/deploy/litpage-trial/notion_clean_zip.py \
  --source-url https://d.kuku.lu/nw5m77sta \
  --work-dir /home/it03/.local/state/litpage-trial/imports/nw5m77sta \
  --output '/home/it03/Downloads/Notion - Clean HTML Export - 1 MB attachments.zip'
```

Use the second source URL and a distinct work/output path for Markdown. The cleaner reads ZIP directory/ranges, validates retained file sizes/CRCs, hashes every retained payload and tests the final ZIP. It avoids downloading excluded large payloads. Its provenance is the source URL, immutable saved directory-tail hash and every retained file hash; it does **not** claim a SHA256 for the entire remote source archive. Range checkpoints stay private. Source HTML/scripts are never executed and source assets are not uploaded to any AI service.

Import the cleaned HTML bundle through the same pipeline with `--archive '<clean HTML ZIP>'`, a distinct `--work-dir`, the existing target volume/owner/HTTPS origin, and `--apply` after planning. Preparation validates the cleanup receipt's hashes/policy, honors exclusions end to end and never stores excluded payloads. `--max-document-bytes` also supports a narrower document-format limit on an ordinary source archive; page Markdown/CSV is retained. A changed policy creates a different operation identity, and a prepared-operation policy mismatch aborts rather than silently reusing old files.

The HTML adapter uses exported HTML page identities, row properties and represented option colors without requiring live Notion API access. Current source: 522 HTML files, 39 CSV databases, 494 CSV rows plus 13 HTML-only rows, 507 total database rows and 3,422 cells. Thirty-two CSV rows have no matching exported HTML body and retain an explicit notice. There is one link target absent from the supplied source, separate from the 121 policy exclusions. Native select/multi-select/status/checkbox/URL/date mappings are used where the export supplies enough information: 110 source fields and 58 represented colored options independently verified. Source user names remain text; no fake Litpage user identities or original status-group/view/history/permission semantics are invented. The prior imported workspace, user records and views are preserved.

Bulk native imports use one permission-checked atomic transaction. A large import can temporarily hold SQLite's write lock, affecting login/bootstrap availability. This run experienced a temporary 502 during that lock and recovered after commit; it is **not** zero-downtime import certification. Inspect the exact source checkpoint/root/transaction before retrying; never replay based only on an HTTP failure. The pre-import and post-import database/files/checkpoint backups must stay together.

`patches/list-alignment.patch` is the maintained UI change. It removes the 922px editor cap from database List rows only, reserves visible property slots even when values are empty, and uses consistent 144px left-aligned columns. Titles shrink/ellipsis before property cells; native editing/grouping remains intact. Hosted checks cover 249 rows at 1920px and 1280px desktop widths. Mobile-specific acceptance is not claimed.

Rebuild the UI patch without copying runtime data or installing dependencies:

```sh
python3 infrastructure/deploy/litpage-trial/build_patched.py \
  --source tmp/litpage-trial/source \
  --log /tmp/opencode/litpage/list-build.log
```

The builder verifies upstream revision and immutable base-image ID, exports only the reviewed original files, applies the maintained patch and builds with network disabled. Pin the resulting image ID in the compose/manifest after checks. Keep the same volume, origins and provider settings. Do not overwrite another user's saved views to repair presentation. The `html_import.e2e.ts` and `list_alignment.e2e.ts` regressions attach to the owned browser and start no app/test server or model call.

## Exported database views and desktop panes (1.4.0)
The HTML pipeline now runs `notion_views.mjs` after the committed base import. It identifies linked collections by source row UUIDs (or a unique collection title for an empty export), references the existing shared collection, and preserves exported row membership/order and visible columns. It converts only baseline-matching tables/aliases, keeps comments and user edits, and restores unchanged cover/icon fields. Dry-run is the default; `--apply` uses the existing owner checkpoint, a recoverable operation receipt and native version-checked transactions. Replaying a committed repair is safe and creates no duplicate rows/views.

A hidden native text property retains source UUIDs so equal titles and later title edits cannot change view membership. This is an **exported membership snapshot**, not the original saved dynamic filter: new rows do not automatically join these views. Use the preserved All records view for all rows and the native Filter control to change rules. Original unexported tab/view configuration, history and permissions remain unavailable. Do not claim source parity from archive counts or sampled browser checks.

`patches/table-layout.patch` and `patches/table-fit.ts` extend the pinned build while retaining `list-alignment.patch`. Small imported tables adapt to their desktop pane; manual column resizing opts that view out of automatic fitting. Wide tables retain horizontal scrolling. No mobile acceptance is implied. Native `notion_views.test.mjs`, `notion_views_lifecycle.test.mjs` (isolated recovered data only), and `notion_table_fit.test.mjs` cover query identity, conflicts, replay, blank status values and layout sizing. Hosted `views.e2e.ts` and `list_alignment.e2e.ts` run with `LITPAGE_VIEWS_ONLY=1`, the task-owned authenticated CDP session and private `LITPAGE_VIEWS_RECEIPT`.

Local images also receive a dedicated `litpage-trial:retain-<image-ID-prefix>` reference before/after a reviewed build. Keep these references while a deployment or recovery still needs the image: moving an unpublished build tag can otherwise make an older image ID unavailable to Docker even while its container remains running. Compose still selects the immutable ID; retention does not authorize image pruning.

## Reference colors (1.4.1)
The maintained `patches/reference-palette.css` and loader patch override shared semantic colors using the supplied screenshots: dark main #191919, side-page #202020, blue controls/focus and quieter semantic option fills. The docked page sets its own primary surface so native table headers, opaque/frozen cells and hover states remain consistent. The blue action shade keeps white button text above4.5:1 contrast; dark/light hosted checks also measure native status labels. No source option identities/data are changed. `LITPAGE_COLORS_ONLY=1` runs the owning color acceptance; run `LITPAGE_VIEWS_ONLY=1` separately for exported-view and List regressions. Original Notion content/tab/filter parity is separate from this palette correction.

# Easy Rent Litpage fork

Upstream: https://github.com/litmers-dev/litpage (MIT). Upstream base: `e4b70e01a70f1625a84e8ea7557aa66d2ef007bf`.

This is the owning repository for Easy Rent's Litpage changes: native desktop database layout fixes, source-reference palette, and reusable Notion import/repair/recovery tooling under `deployment/`. See [deployment/README.md](deployment/README.md).

GitHub Actions are manual-only. The upstream maintainer's k3s deploy workflow is retained as disabled historical source (`.github/workflows/k3s-deploy.yml.reference`); it must not deploy to the upstream registry. Fork creation/publication does not change the running trial, its persistent volume, credentials or Cloudflare routing.

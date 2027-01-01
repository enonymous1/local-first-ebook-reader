# Workflows

Two GitHub Actions workflows. There is no build step: Pages publishes
the shipped files as-is, staged to leave tests, fixtures, docs, and repo
plumbing out of the artifact.

## CI (`.github/workflows/ci.yml`)

Runs on every push to `main` and on pull requests. One job, Gate, runs
`npm run gate` (syntax check plus the full Node test suite). There are
no dependencies to install; `package.json` declares none.

## Deploy to GitHub Pages (`.github/workflows/pages.yml`)

Runs on push to `main`, plus manual `workflow_dispatch`. Split into two
jobs so a failing gate blocks the deploy and a transient deploy failure
can be re-run on its own:

- Validate: the same gate as CI.
- Deploy: stages the site with rsync (excluding `.git/`, `.github/`,
  `tests/`, `docs/`, `node_modules/`, and `package.json`), uploads the
  staged folder as the Pages artifact, and deploys it. Staging is
  packaging, not a build step; shipped files are copied byte for byte.
  Carries the `pages: write` and `id-token: write` permissions and the
  `github-pages` environment. Concurrency group `pages` allows one
  deploy at a time and never cancels one in flight.

One-time setup, done by the repo owner: Settings, Pages, Source:
GitHub Actions. Enable that before pushing this workflow, or the first
deploy run fails and needs a re-run after enabling.

## Actions used

All actions are published by GitHub (the `actions` org). Major versions
were verified against each repo's latest release on 2027-01-01.

| Action | Vendor and link | Typical usage here |
| --- | --- | --- |
| `actions/checkout@v7` | GitHub, https://github.com/actions/checkout | Check out the repo in every job. |
| `actions/setup-node@v7` | GitHub, https://github.com/actions/setup-node | Install Node 24 for the gate. |
| `actions/configure-pages@v6` | GitHub, https://github.com/actions/configure-pages | Read the Pages site configuration before upload. |
| `actions/upload-pages-artifact@v5` | GitHub, https://github.com/actions/upload-pages-artifact | Package the staged site folder as the Pages artifact. |
| `actions/deploy-pages@v5` | GitHub, https://github.com/actions/deploy-pages | Deploy the artifact to GitHub Pages. |

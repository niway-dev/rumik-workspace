# Contributing to Rumik

Bug reports, ideas and questions are welcome. Everyone who takes part follows the
[code of conduct](CODE_OF_CONDUCT.md).

## Report a bug or suggest a feature

1. Search the [open issues](https://github.com/niway-dev/rumik-workspace/issues) first.
2. For a bug, give the product (web app, desktop app or CLI), its version, the steps to reproduce
   it, and what you expected.
3. For a feature, describe the problem before the solution.

Do not report a vulnerability in an issue. [SECURITY.md](SECURITY.md) has the private channel.

## Code contributions

**We do not merge outside code yet.** Rumik is published under the AGPL-3.0 and may also be offered
under a commercial license, so outside code needs a contributor agreement that is not written yet.
Until it is, open an issue and describe the change. You are free to fork Rumik under its
[license](README.md#license).

## Work on the code

[Fork and self-host](docs/fork-and-self-host.md) explains how to run Rumik on your own Convex and
Cloudflare accounts. The README has the [local development](README.md#local-development) commands;
`bun run setup` reads the maintainers' secret store, so a fork sets its own variables as that guide
describes.

Before you change something, read [the architecture invariants](docs/architecture.md),
[CLAUDE.md](CLAUDE.md) and the document of the feature in [docs/features/](docs/features/).

## Pull requests

- Work on a branch. Nothing is pushed directly to `main`.
- `bun run verify` must pass. It runs lint, formatting, type-check, package builds and tests.
- Commit messages and pull request titles follow
  [Conventional Commits](https://www.conventionalcommits.org/), for example
  `fix(web): keep the screen when a member navigates offline`. Releases are derived from them.
- Fill in the pull request template, with evidence for each claim.
- A decision that changes how a feature works is recorded in that feature's `## Decisions` section,
  in the same pull request.

## Licenses in this repository

New code takes the license of the package it lives in; the [README](README.md#license) lists them.
MIT packages must not depend on AGPL ones, and `bun run boundary:check` enforces it.

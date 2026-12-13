---
title: GitHub integration (branch names and issue references)
description: How an issue becomes a git branch name and how a pull request's text is turned into issue references. The GitHub App, webhooks and status rules are not built yet.
lastVerified: 2026-12-11
paths:
  - packages/domain/src/git
  - packages/sync-react/src/branch-copy.ts
  - packages/convex-api/convex/model/workspaces.ts
  - packages/convex-api/convex/model/validation.ts
  - apps/fullstack-fn-and-convex/src/components/issues/peek-drawer.tsx
  - apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx
  - apps/desktop-tauri/src/features/issues/issue-peek.tsx
  - apps/desktop-tauri/src/features/issues/team-issues-screen.tsx
---

## What it does

An issue's branch name is computed on demand, so a branch created from it carries the immutable issue key (`feat/rmk-12-sign-in-on-desktop`) and a later pull request can be linked to the issue by that key. A member copies it from the issue peek on the web and on the desktop. A second, pure function reads a pull request's branch, title and description and returns the issues it refers to, and whether merging should close each one.

Only the two pure functions, the workspace template and the copy action ship today. Nothing calls `extractIssueReferences` yet: the GitHub App, the webhook inbox, `pullRequestLinks` and the status rules are a later layer (Layer 9b of the scoped data model spec). Rumik never writes to GitHub.

## How it works

- `formatBranchName` (`@rumik/domain/git`) takes the key, title, label names, team key and the workspace template, and returns the name. Web, desktop and, later, the CLI and MCP call the same function, so they return the same string. Nothing is stored on the issue.
- `{type}` comes from the label names, case-insensitive, by a fixed priority that ignores label order: `bug`/`fix`/`hotfix` give `fix`, then `docs`/`documentation`, `chore`/`maintenance`, `refactor`, `test`/`tests`, `perf`/`performance`; no match gives `feat`. A `typeOverride` beats the labels.
- The slug is the title with accents stripped (NFKD plus a few letters NFKD leaves alone, such as `ß` and `ø`), lowercase ASCII and single hyphens. Symbols-only or non-Latin titles give an empty slug, and the separator before it is dropped (`feat/rmk-12`).
- The whole name is at most 72 characters. Only the slug gives way, cut at a hyphen (or at the budget for one very long word), so `{type}/{key}` is never truncated. The result is also checked against git's ref rules, which the tests cross-check with the real `git check-ref-format`.
- `extractIssueReferences` (`@rumik/domain/git`) matches only `[issuePrefix, ...previousPrefixes]` (longest first), a number with no leading zero, and no ASCII letter or digit on either side. A previous prefix resolves to the current one, so `OLD-7` and `RMK-7` are one issue.
- Before scanning, the description loses HTML comments and fenced code blocks (inline code stays), and every URL is dropped unless it is on one of the deployment's own origins, where only the issue key in it counts. Commits are never scanned.
- Per key: `skip`, `ignore` or `no-link` before it removes it everywhere. An explicit `Fixes`/`Closes`/`Resolves` (also in a comma or `and` list) closes. An explicit `Refs`/`Part of`/`Relates to`/`Towards`/`See` does not close, even when the branch or title names the key. With no keyword, the branch or title closes and a body-only mention does not.
- Keys are merged after canonicalizing and capped at 10, in branch, then title, then body order. The result says if it was cut.
- `workspaces.branchNameTemplate` is optional (absent means `{type}/{key}-{slug}`). `updateWorkspace` is admin only, stores it after `validateBranchTemplate` and sends `null` to go back to the default. `getWorkspace` returns it (`null` for the default) and the `ws` feed carries it to the replica.
- The peek's "Copy branch name" button and `Cmd/Ctrl+Shift+.` call `copyIssueBranch` (`@rumik/sync-react`). It is disabled on a `DRAFT` issue, which has no number. A read-only admin copies and nothing more, with no error.
- The personal toggle "Start the issue when I copy its branch name" (default off) moves a `backlog` or `unstarted` issue to the team's first `started` status (`resolveAutoStartStatus`). A started, review, completed or canceled issue never moves.

## Contracts

- **The template always holds `{key}` or `{KEY}`:** linking depends on it. Allowed placeholders are `{type}`, `{key}`, `{KEY}`, `{slug}` (at most once) and `{team}`; literal text may use letters, digits and `. _ / -`. An invalid stored template falls back to the default instead of failing.
- **The cap is on the branch name, not the slug:** a template whose fixed part would leave under 8 characters for the slug is rejected.

## Decisions

- **Branch names are derived, not stored**: linking uses the immutable key, and every client must emit the same ref. _Rejected:_ a `branchName` field on `issues`. _Reopen when:_ a team needs per-issue custom branch names on the server.
- **Default `{type}/{key}-{slug}`**: readable in `git branch` and fine for branches an agent creates. _Rejected:_ `{user}/{key}-{slug}` (poor fit for agents) and a bare `rmk-12`. _Reopen when:_ teams ask for a per-member default.
- **A key is matched only against the workspace's prefixes**: `UTF-8`, `SHA-256` and other trackers' keys can never link or use up the cap of 10. _Rejected:_ a generic `[A-Z]{2,5}-\d+` or `\b` pattern. _Reopen when:_ a workspace must link several prefixes it does not own.
- **The preference lives in the member's synced `memberPrefs` row**: `autoStartOnBranchCopy` follows the member to every device. A device copies its old `localStorage` value (`rumik.autoStartOnBranchCopy`) only once the replica holds that scope's `memberPrefs` rows (the scope's `syncSchema` record lists the table) and a fresh read of the row has no value, and it sends the value with `ifUnset`, so the server keeps one that another device already stored, and removes the key only once the synced row holds a value with no `memberPrefs` write queued or rejected. Until the scope is ready, a change stays in `localStorage` and the same migration sends it. _Rejected:_ overwriting the row from a device's stale key (a second device would clobber the choice made on the first), and removing the key right after the write is queued (a rejected write would lose the choice). _Reopen when:_ the toggle needs a second scope or a per-team value.
- **Auto-start is skipped while editing into a private draft**: a draft is not a live move. _Reopen when:_ a draft status change needs the same trigger.

## Gotchas

- `@rumik/domain/git` is pure on purpose: no I/O, no clock, no `Intl`. Keep it that way or the CLI and MCP could return a different name.
- `userEvent.setup()` replaces `navigator.clipboard` in tests, so tests read the clipboard back instead of stubbing it.

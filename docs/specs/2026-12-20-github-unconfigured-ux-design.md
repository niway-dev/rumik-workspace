# GitHub App unconfigured UX and deployment-aware Onboarding Step 9

- **Status:** GSD, one PR (2026-12-20). Tracker: [#252](https://github.com/niway-dev/rumik-workspace/issues/252).
- **Parents:** [github-integration](../features/github-integration.md) and [workspace-and-teams](../features/workspace-and-teams.md). Where this spec and a shipped feature doc differ, the feature doc is right.

## Summary (one minute)

This is a bounded UX fix for two screens that treated an unconfigured deployment as a dead end.
When `github:getSetupStatus` reports `configured === false && manifestSetupAllowed === false`,
Settings → Integrations now renders a structured status card: a neutral "Not enabled on this
instance" badge, a one-sentence explanation of the read-only GitHub App, what already works without
it (copying branch names from any issue), and a closed-by-default operator section with copyable
commands to enable the one-click Manifest Flow or set the six `GITHUB_APP_*` credentials. Onboarding
Step 9 queries `github:getSetupStatus` once the workspace exists: it keeps the primary "Connect the
GitHub App" button only when the App is configured or manifest setup is allowed for the member;
otherwise it shows a short status note and demotes the link to secondary setup instructions while
keeping the branch name template preview active. No server function, schema, environment gate or
security check changes.

- **Release strategy:** `safe` — client-only copy and layout changes in two screens plus tests and
  docs; no schema, server, migration, permission or environment behavior changes. Rollback is
  reverting the PR.

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                    | Why                                                                                                                                                                                                                                                                                             | Reopen when                                                                                                                                                                                                                                              | Lands in                                                                                                                                                                                                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 1   | Settings → Integrations replaces the unconfigured one-liner with a structured status card: a neutral `Not enabled on this instance` chip, what the read-only GitHub App links and moves, what already works (branch names via `{type}/{key}-{slug}`), and a closed-by-default `<details>` for instance operators.                                                                                           | Source: AC1. A deployment state should read as intentional, not broken; the operator instructions stay quiet until someone needs them. _Rejected:_ keeping the one-liner, or showing deployment commands to every viewer by default.                                                            | Non-operators commonly configure deployments from this screen, or the card grows past one screen.                                                                                                                                                        | [github-integration](../features/github-integration.md)                                                                                                                                                                                           |
| 2   | Operator instructions reuse `CommandBox` and show `bunx convex env set GITHUB_APP_MANIFEST_SETUP_ENABLED true` (run from `packages/convex-api`), the optional `INSTANCE_OPERATOR_EMAILS` allowlist, and the six credential keys from `GITHUB_APP_ENV_KEYS` (`GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`). | Source: AC1, checked against `lib/githubCrypto.ts` (`resolveGitHubAppCredentials`, `GITHUB_APP_ENV_KEYS`), `model/github.ts` (`getSetupStatus`) and the existing Convex setup commands in `docs/features/auth.md`. _Rejected:_ a new setup form, or a variable list maintained only in UI copy. | Convex gains runtime env writes, or the credential variable list changes.                                                                                                                                                                                | [github-integration](../features/github-integration.md)                                                                                                                                                                                           |
| 3   | Onboarding Step 9 reads `api.github.getSetupStatus` once a workspace exists. When `configured                                                                                                                                                                                                                                                                                                               |                                                                                                                                                                                                                                                                                                 | manifestSetupAllowed`, it keeps the primary "Connect the GitHub App" button; otherwise it shows the not-enabled status note and a secondary "View setup instructions in Settings → Integrations" link, keeping the branch template and previews visible. | Source: AC2. A primary CTA that lands on an unconfigured screen is deceptive; branch names work locally without the App, so the step still has something useful to show. _Rejected:_ always showing the primary CTA, or hiding the step entirely. | Onboarding needs more deployment states (for example installation health), or GitHub moves out of onboarding. | [github-integration](../features/github-integration.md), [workspace-and-teams](../features/workspace-and-teams.md) |
| 4   | The change is client-only: no new Convex query, no change to `GITHUB_APP_MANIFEST_SETUP_ENABLED`, `INSTANCE_OPERATOR_EMAILS` or owner checks. The screens display only what `getSetupStatus` already returns.                                                                                                                                                                                               | Source: AC3. The existing gated query already exposes the two booleans a member needs; keeping the card explanatory preserves the security boundary. _Rejected:_ returning the raw deployment flag or operator list to the client, or adding a bypass path.                                     | A screen needs a deployment-wide status that is safe to expose but absent from `getSetupStatus`.                                                                                                                                                         | [github-integration](../features/github-integration.md)                                                                                                                                                                                           |

## Open questions

None blocking. Decisions 1 to 3 include copy and layout choices that can be vetoed on the PR without
touching the server.

## Out of scope

- Server, Convex schema, query or environment-gate changes (including any way to enable Manifest Flow
  from the UI).
- New GitHub App permission scopes, webhook behavior, pull request linking or status rules.
- Onboarding edits outside Step 9 (other steps, rail, preview layout or copy).
- Real GitHub App installation; the tests use stubbed query results.

## Acceptance criteria

- **AC1 — Settings → Integrations unconfigured state:** In
  `apps/fullstack-fn-and-convex/src/components/github/integrations-settings.tsx`, when
  `configured === false && manifestSetupAllowed === false` (and there is no partial-env problem),
  replace the bare one-liner with a clear status card explaining what the read-only GitHub App does,
  that branch names already work without it, and an operator/self-hosting section with copyable
  instructions naming every credential variable in `GITHUB_APP_ENV_KEYS`, the
  `GITHUB_APP_MANIFEST_SETUP_ENABLED=true` path and optional `INSTANCE_OPERATOR_EMAILS`.
- **AC2 — Deployment-aware Onboarding Step 9:** In `onboarding-flow.tsx` and `step-forms.tsx`, query
  `api.github.getSetupStatus` when a workspace exists so Step 9 shows the active "Connect the GitHub
  App" CTA only when `configured || manifestSetupAllowed`; otherwise show a status note, demote the
  link to secondary setup instructions, and keep the branch name template preview active.
- **AC3 — Security invariants intact:** No change to server enforcement of
  `GITHUB_APP_MANIFEST_SETUP_ENABLED` or `INSTANCE_OPERATOR_EMAILS`; no new public function, route or
  client-visible operator data.
- **AC4 — Tests and validation:** Tests cover both configured/manifest-allowed and unconfigured
  states on Integrations and Step 9; `bun run verify` passes; feature docs describe the new states.

## Layers

| Layer | Goal                                                                                                  | Acceptance criteria | PR           |
| ----- | ----------------------------------------------------------------------------------------------------- | ------------------- | ------------ |
| 1     | Unconfigured Integrations card, deployment-aware Step 9, tests and feature doc updates in one change. | AC1–AC4             | Against main |

## Validation plan

1. Update `integrationsSettings.test.tsx` to assert the unconfigured card's status chip, read-only App
   explanation, branch-name note and operator section commands/variable names, while existing tests
   still cover manifest-allowed and configured states.
2. Update `onboardingFlow.test.tsx` with Step 9 cases for configured, manifest-allowed and
   unconfigured `github:getSetupStatus` responses, asserting the CTA/link labels, status note and
   branch template presence.
3. Confirm the server tests for `getSetupStatus` and Manifest Flow remain unchanged and green.
4. Run `bun run verify` on the final head with its exit code captured, run one independent review
   pass, apply valid findings and re-run verification.

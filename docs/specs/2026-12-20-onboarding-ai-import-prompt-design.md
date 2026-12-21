# Onboarding Step 5: CLI setup and copyable AI import prompt

- **Status:** accepted (2026-12-20). Branch: `t3/onboarding-cli-import-prompt`. Tracker: [#253: Onboarding Step 5: full CLI setup commands and copyable AI import prompt](https://github.com/niway-dev/rumik-workspace/issues/253).
- **Release strategy:** `safe` — web UI copy and client-only flow state; no Convex schema, mutation or API change. Rollback is the previous web build.
- **Risk:** low — isolated to the onboarding Step 5 model, forms, preview and tests.

## Summary (one minute)

Step 5 (_Bring your work_) offers three explicit choices: **import with an AI agent** (recommended default), **import from Linear in the terminal**, or **start empty**. The AI choice shows a compact viewer (a four-line peek, Copy prompt, and View prompt that opens the full text in a dialog) for a self-contained prompt interpolated with the workspace's `siteUrl`, workspace slug and target team key and never containing a real secret. It tells Claude Code, Codex, Gemini or any coding agent to install `rumik-cli`, run `rumik skill install` and `rumik guide`, authenticate with a `publish`-scoped key, inspect `rumik context --json`, dry-run, and migrate from Linear or any other tracker/export. The CLI choice shows the complete ordered setup and Linear import commands, a new-tab link to Settings → Agents, and the `publish` scope note for live imports and comments. The live preview follows the selected choice.

## Decisions

| #   | Decision                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                         | Reopen when                                                         | Lands in                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------- |
| 1   | `Your call.` Three source cards (`agent`, `linear`, `empty`) in the existing radio group instead of an extra segmented toggle inside one import option.                                                                       | Every choice is visible at once, keyboard navigation matches the existing radio group, and the live preview has one unambiguous mode per card. _Rejected:_ a segmented toggle that hides whether the agent or the terminal runs the import. | Step 5 gains more import sources or the card list grows past three. | `docs/features/workspace-and-teams.md` |
| 2   | `Your call.` The default source for a fresh flow is `agent` (recommended).                                                                                                                                                    | The step is guidance only; making the fastest migration path visible first addresses the friction the brief describes. _Rejected:_ keeping `empty` as the default.                                                                          | Users routinely want a clean board as the default.                  | `docs/features/workspace-and-teams.md` |
| 3   | `Source: brief.` `importAgentPrompt({ siteUrl, teamKey, workspaceSlug })` is a pure builder in `flow-model.ts`; it interpolates only the public URL, slug and team key and uses placeholders for secrets.                     | Keeps the prompt testable, follows the copy-only agent handoff invariant, and guarantees no secret is baked into rendered copy. _Rejected:_ a hardcoded UI string that loses workspace context.                                             | CLI setup commands or the import workflow change.                   | `docs/features/workspace-and-teams.md` |
| 4   | `Source: brief.` The terminal block reuses `connectCliCommands({ siteUrl })` and appends the Linear dry-run and live import commands, with a Settings → Agents link that opens in a new tab and explains the `publish` scope. | One source of truth for install, auth, skill and doctor ordering; the link mirrors the Agents step. _Rejected:_ duplicating the setup sequence in Step 5.                                                                                   | The shared CLI setup block changes shape.                           | `docs/features/workspace-and-teams.md` |
| 5   | `Source: brief.` Only Step 5 files, its tests, this spec and the workspace feature doc change.                                                                                                                                | Sibling onboarding PRs touch other steps and must merge cleanly.                                                                                                                                                                            | Another PR needs shared onboarding state changes.                   | `docs/features/workspace-and-teams.md` |

## Open questions

None.

## Out of scope

- Minting an agent key inside Step 5, running the import or spawning any CLI.
- Changing Steps 1–4 or 6–11.
- Server changes, new Convex functions or persisted import preferences.

## Acceptance criteria

- **AC1 — Copyable AI prompt:** Step 5 shows a copyable prompt from `importAgentPrompt({ siteUrl, teamKey, workspaceSlug })` pre-filled with `siteUrl`, the workspace slug and the first team's key, never containing a real secret. The prompt covers installing `rumik-cli`, `rumik skill install`, `rumik guide`, `rumik doctor` and `rumik whoami --json` (verifying the active workspace slug and `publish` scope before writing), authenticating with a `publish`-scoped key (or `RUMIK_URL` + `RUMIK_API_KEY`), `rumik context --json`, Linear `--dry-run` then live `rumik import linear`, and other trackers/local files through `rumik issues create`, `rumik docs create`, and `rumik docs checkout` then `rumik docs push --team`, plus the Markdown dialect rules.
- **AC2 — Complete terminal setup:** Step 5 shows the ordered commands (install CLI, `rumik auth login`, `rumik skill install`, `rumik doctor`, Linear `--dry-run`, real `rumik import linear`) and a Settings → Agents link opening in a new tab explaining that `publish` scope is required for live import and comments.
- **AC3 — Commands verified:** every command and flag in the prompt and command box exists in `packages/cli/src/`.
- **AC4 — Tests:** `onboardingFlow.test.tsx` covers the generated prompt, the full command sequence, the Settings link and copy button behavior.
- **AC5 — Docs and verification:** `docs/features/workspace-and-teams.md` is updated in place and `bun run verify` passes.

## Failures to protect against

- A real secret or a stored key placeholder that looks like a secret leaking into the prompt or terminal block.
- Missing `publish` scope guidance causing issues to stage as private drafts and comments to be skipped silently.
- A command or flag that the CLI does not implement.
- The preview or source copy showing a mode different from the selected card.
- Selecting a source accidentally sending new data to the workspace-creation mutation.

## Validation plan

1. Unit tests for `importAgentPrompt` and `importLinearCommands` values: interpolated URL/slug/team key, no real secrets, required commands/flags and ordering.
2. Component tests for Step 5: default agent prompt, switching to terminal commands, Settings → Agents link attributes and publish note, switching to empty, copy buttons calling `navigator.clipboard.writeText` with the displayed text.
3. Check every referenced command/flag against `packages/cli/src/commands/` and `guide.ts`.
4. Update `docs/features/workspace-and-teams.md` in place and run `bun run verify`.

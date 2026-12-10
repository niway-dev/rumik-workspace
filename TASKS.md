# Tasks: spike/markdown-round-trip

Source: `docs/plans/2026-12-09-scoped-data-model/05-markdown-round-trip.md` (on `origin/plan/scoped-data-model`).

## Done

- AC1: `packages/markdown` (`@rumik/markdown`): editor schema, `markdownToProsemirror`,
  `prosemirrorToMarkdown`, `UnsupportedMarkdownError`, one fixture per schema row, and the
  `file direction round-trips <fixture>` test (green).

## Left

- AC2: `src/__tests__/arbitraries.ts` (with `normalize`) and the editor-direction fast-check test.
- AC3: the `unsupported constructs raise a typed import error` test (the errors are already thrown).
- AC4: the `/dev/markdown` route, `@tiptap/react` in the web app, regenerated `routeTree.gen.ts`.
- AC5: `docs/features/docs-bank.md` with the dialect, decisions, unsupported list and result table.

## Next step

AC2: write `arbitraries.ts` following the grammar in the doc, then the 500-run property test.

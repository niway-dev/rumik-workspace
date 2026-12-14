- Package import rules: `domain` never imports from `application` or `infra-*`; `application`
  never imports from `infra-*` (uses domain interfaces); `infra-*` never imports from `application`.
- Desktop Tauri boundary (`apps/desktop-tauri/`): the `application` sync engine and use cases run
  in the webview over typed Rust commands (`TauriLocalStore`). The Rust core owns SQLite and the
  webview never sends raw SQL. Any change to Rust commands must regenerate and commit
  `apps/desktop-tauri/src/bindings.ts`.
- Env / Varlock: never add `.dev.vars` files, never add `vars` / `[vars]` / `[env.*]` blocks to
  `wrangler.jsonc`, and never deploy with bare `wrangler deploy` (must use `varlock-wrangler deploy`).
  Vite apps use `varlockCloudflareVitePlugin` (never alongside `cloudflare()`) and client code reads
  `ENV.X` instead of `import.meta.env`. `src/env.generated.ts` must never be hand-edited.
- No `postinstall` or other package lifecycle scripts anywhere.
- Convex file and directory names under `convex/` (except `_generated/`) must match `[A-Za-z0-9_.]`
  (no hyphens).
- StyleX & CSS layers: global CSS rules must live inside `@layer` (never unlayered global rules that
  override StyleX layers), and every web app's `postcss.config.cjs` must keep the `web-ui` component,
  `lib/**/*.stylex.ts`, and `tokens/stylex/*.stylex.ts` include globs.
- Documentation: repo-wide invariants live in `docs/architecture.md` and feature decisions in
  `docs/features/<slug>.md` (`## Decisions`); never create ADR files.

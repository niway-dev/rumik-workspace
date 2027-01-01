import { defineConfig } from "tsdown";

export default defineConfig({
  // Entry points for each domain layer
  entry: {
    // What each role can do (the capability table), consumed as `@rumik/domain/access`.
    access: "src/access/index.ts",
    audit: "src/audit/index.ts",
    constants: "src/constants/index.ts",
    // Deployment identity types and the same-origin logo rule, consumed as `@rumik/domain/deployment`.
    deployment: "src/deployment/index.ts",
    // Every keyboard shortcut (catalog, conflict checker, formatter, pure matcher), consumed as
    // `@rumik/domain/shortcuts`.
    shortcuts: "src/shortcuts/index.ts",
    // Dev-build feature flags, consumed as `@rumik/domain/flags`.
    flags: "src/flags/index.ts",
    types: "src/types/index.ts",
    schemas: "src/schemas/index.ts",
    repositories: "src/repositories/index.ts",
    // Branch names and pull request issue references, consumed as `@rumik/domain/git`.
    git: "src/git/index.ts",
    // Getting started checklist items, roles and the progress merge, consumed as
    // `@rumik/domain/onboarding`.
    onboarding: "src/onboarding/index.ts",
    // Usernames and the mentions a comment's Markdown carries, consumed as `@rumik/domain/people`.
    people: "src/people/index.ts",
    // Scope primitives (logical ids, scope keys, actors, operation envelope),
    // consumed as `@rumik/domain/scope`.
    scope: "src/scope/index.ts",
    // Sync primitives shared by every local store: `titleWords` and the replica v1 DDL,
    // consumed as `@rumik/domain/sync`.
    sync: "src/sync/index.ts",
    // Docs Explorer tree, `a/b` compaction, outline and spec doc candidates, consumed as
    // `@rumik/domain/docs`.
    docs: "src/docs/index.ts",
    // Saved views (filter schema, day math, evaluator, refs, presets), consumed as
    // `@rumik/domain/views`.
    views: "src/views/index.ts",
    // The calendar's date math and sprint-band placement, a zod-free subpath consumed by the
    // presentational web-ui build as `@rumik/domain/views/calendar`.
    "views/calendar": "src/views/calendar.ts",
    // Sprint dates, state, overlap and rollover target, consumed as `@rumik/domain/sprints`.
    sprints: "src/sprints/index.ts",
    // Team workflow documents and the agentic preset, consumed as `@rumik/domain/workflow`.
    workflow: "src/workflow/index.ts",
  },

  exports: {
    devExports: true,
  },
  // Output formats
  format: ["esm"],

  // Output settings
  outDir: "dist",
  clean: true,
  sourcemap: true,

  // TypeScript settings
  dts: true, // Generate .d.ts files

  // Target environment
  target: "es2022",

  // Bundle settings
  treeshake: true,
  minify: false, // Keep readable for library distribution
});

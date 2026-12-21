// Every in-app and OS-global keyboard shortcut: the `as const` catalog, conflict checker, formatter
// and pure matcher. Pure TypeScript: no React, no DOM, no Zod. Exposed as `@rumik/domain/shortcuts`
// and re-exported by `@rumik/domain/constants`.
export * from "./types";
export * from "./conflicts";
export * from "./catalog";
export * from "./global";
export * from "./format";
export * from "./matcher";

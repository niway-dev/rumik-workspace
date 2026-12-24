/**
 * Runs TypeScript 7, the native compiler, with the arguments it was given: every `check-types`
 * script calls it (`bun ../../scripts/tsc7.ts --noEmit`). TypeScript 7 is installed next to 5.9 as
 * the root alias `typescript-7`, because the declaration builds (tsdown's rolldown-plugin-dts,
 * web-ui's vite-plugin-dts) still need the 5.9 JS API that 7 no longer ships. Both packages name
 * their binary `tsc`, so the alias cannot be reached as `tsc`; this script loads its entry instead.
 * See the TypeScript 7 decision in docs/features/ci-and-release.md.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// `package.json` is the one path the package's `exports` lets us resolve; the entry sits beside it.
const root = dirname(createRequire(import.meta.url).resolve("typescript-7/package.json"));
await import(pathToFileURL(join(root, "lib", "tsc.js")).href);

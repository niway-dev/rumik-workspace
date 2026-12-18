/**
 * One set of StyleX compiler options shared by `@astrojs/react` (`astro.config.mjs`)
 * and `@stylexjs/postcss-plugin` (`postcss.config.mjs`), extending the shared
 * `packages/web-ui/stylex.options.cjs` so class names generated for `@rumik/web-ui`
 * and local landing islands always match.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { stylexOptions: shared } = require("../../packages/web-ui/stylex.options.cjs");

export const stylexOptions = {
  ...shared,
  unstable_moduleResolution: { type: "commonJS", rootDir: __dirname },
  // The PostCSS scan also reads `@rumik/web-ui` sources, which resolve their own `@/*` imports.
  aliases: {
    "@/*": [path.join(__dirname, "src/*"), path.join(__dirname, "../../packages/web-ui/src/*")],
  },
};

export const stylexSources = [
  "src/**/*.{ts,tsx}",
  "../../packages/web-ui/src/components/**/*.tsx",
  "../../packages/web-ui/src/lib/**/*.stylex.ts",
  "../../packages/tokens/stylex/*.stylex.ts",
];

/**
 * `@stylexjs/postcss-plugin` writes the atomic CSS where a stylesheet says
 * `@stylex;` (src/harness.css). The include list covers the web-ui components
 * the harness renders, their `lib` helpers and the shared tokens, the same globs
 * as apps/desktop-tauri/postcss.config.cjs; dropping `lib` leaves defineConsts
 * undefined and the components render unstyled.
 */
const { stylexOptions } = require("./stylex.options.cjs");

module.exports = {
  plugins: {
    "@stylexjs/postcss-plugin": {
      ...stylexOptions,
      include: [
        "../../packages/web-ui/src/components/**/*.{ts,tsx}",
        "../../packages/web-ui/src/lib/**/*.stylex.ts",
        "../../packages/tokens/stylex/*.stylex.ts",
        "./src/**/*.{ts,tsx}",
      ],
      useCSSLayers: true,
    },
  },
};

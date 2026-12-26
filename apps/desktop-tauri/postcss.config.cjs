/**
 * `@stylexjs/postcss-plugin` scans the StyleX sources listed in `include` and
 * writes their atomic CSS where a stylesheet says `@stylex;` (src/app/v5.css).
 * The include list covers this app, the web-ui components it renders, and the
 * shared tokens, because each of them defines or uses StyleX styles. Dropping
 * the `lib` glob leaves the `defineConsts` the components read undefined.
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

/**
 * Collects StyleX rules from this site's React islands, `@rumik/web-ui` and `@rumik/tokens`
 * into the stylesheet containing `@stylex;` (`src/styles/stylex.css`).
 */
import syntaxTypescript from "@babel/plugin-syntax-typescript";
import stylexPostcss from "@stylexjs/postcss-plugin";
import { stylexOptions, stylexSources } from "./stylex.options.mjs";

export default {
  plugins: [
    stylexPostcss({
      include: stylexSources,
      exclude: ["**/*.test.*"],
      babelConfig: {
        babelrc: false,
        configFile: false,
        plugins: [["@stylexjs/babel-plugin", stylexOptions]],
        overrides: [
          { test: /\.tsx$/, plugins: [[syntaxTypescript, { isTSX: true }]] },
          { test: /\.ts$/, plugins: [[syntaxTypescript, { isTSX: false }]] },
        ],
      },
      useCSSLayers: true,
    }),
  ],
};

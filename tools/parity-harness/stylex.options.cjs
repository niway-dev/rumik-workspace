/**
 * The harness's StyleX options. It starts from the shared set in
 * packages/web-ui/stylex.options.cjs and only adds the module-resolution root
 * and the `@/*` alias that web-ui's own sources use (the Vite plugin and the
 * PostCSS plugin read this one object so their class names match).
 */
const path = require("node:path");
const { stylexOptions: shared } = require("../../packages/web-ui/stylex.options.cjs");

const stylexOptions = {
  ...shared,
  unstable_moduleResolution: { type: "commonJS", rootDir: __dirname },
  aliases: {
    "@/*": [path.join(__dirname, "../../packages/web-ui/src/*")],
  },
};

module.exports = { stylexOptions };

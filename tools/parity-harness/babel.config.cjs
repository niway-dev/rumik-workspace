/**
 * Read ONLY by @stylexjs/postcss-plugin, which parses the files in its `include` globs (the web-ui
 * components, `__tests__` included, use TypeScript syntax) to find stylex.create calls.
 */
const { stylexOptions } = require("./stylex.options.cjs");

module.exports = {
  presets: ["@babel/preset-typescript", ["@babel/preset-react", { runtime: "automatic" }]],
  plugins: [["@stylexjs/babel-plugin", stylexOptions]],
};

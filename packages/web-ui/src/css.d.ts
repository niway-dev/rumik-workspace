// Side-effect CSS imports (`import "./markdown-content.css"`): Vite bundles them, and TypeScript 7
// checks that every side-effect import resolves (`noUncheckedSideEffectImports` is on by default),
// so it needs a declaration. web-ui does not load `vite/client` types, which would also declare
// `import.meta.env` and hide a misuse of it in a package that must not read env.
declare module "*.css";

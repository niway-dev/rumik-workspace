# @rumik/tokens

Design tokens for the monorepo, in two forms:

- **StyleX tokens** (`stylex/tokens.stylex.ts`): the Niway light and dark values
  as `defineVars` / `createTheme`. Web apps and web-ui components import them
  with `stylex.props`.
- **shadcn CSS variables** (`css/theme.css`): the `--background`, `--primary`,
  `--destructive`… variables that the web-ui components read, with the Niway
  values. Dark mode is the `.dark` class.

There is also a generator (`src/`) that writes two sheets: `css/tokens.css`
(`--mt-*` prefix, imported by no app) and `css/tokens.desktop.css` (unprefixed,
imported by `apps/desktop-tauri` through `@rumik/tokens/css/desktop`). Its
palette is separate from the web one above.

## Exports

| Import                        | Resolves to                          |
| ----------------------------- | ------------------------------------ |
| `@rumik/tokens/tokens.stylex` | `stylex/tokens.stylex.ts`            |
| `@rumik/tokens/stylex`        | same file as above                   |
| `@rumik/tokens/motion.stylex` | `motion` consts: durations, easings  |
| `@rumik/tokens/radii.stylex`  | `radii` consts: radius per surface   |
| `@rumik/tokens/type.stylex`   | `typeScale` consts: interface text   |
| `@rumik/tokens/layers.stylex` | `layers` consts: z-index per role    |
| `@rumik/tokens/css/theme.css` | shadcn variables (light + `.dark`)   |
| `@rumik/tokens/css`           | `--mt-*` stylesheet (generated)      |
| `@rumik/tokens/css/desktop`   | unprefixed desktop sheet (generated) |
| `@rumik/tokens`               | `--mt-*` TS objects                  |

The `files` list publishes `css`, `dist`, `src` and `stylex`.

## Rebranding

Change the values in two places, and keep them equal:

1. `stylex/tokens.stylex.ts`: the light `tokens` and the `darkTheme` overrides.
2. `css/theme.css`: the `:root` and `.dark` blocks.

`src/theme.test.ts` checks that `theme.css` defines every variable the
components read, and pins the Niway values. Update the pinned values with the
rebrand.

## Using the shadcn components

web-ui's components in `src/components/ui` come from the shadcn-cssinjs
registry. Add a new one with:

```bash
bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json
```

Then export it from `packages/web-ui/src/index.ts`.

## Editing the generated sheets

Edit `src/base.ts` or `src/themes/*.ts`, then run `bun run generate` to rewrite
`css/tokens.css` and `css/tokens.desktop.css`. `bun run test` fails if the committed CSS is stale.

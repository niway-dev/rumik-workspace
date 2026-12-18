# Rumik Cusco Brand Assets

Official Rumik logo marks and hero animations, inspired by Cusco's Twelve-Angled Stone
(_Piedra de los 12 Ángulos_).

## Asset inventory

| File                                                         | SHA-256                                                            | Usage                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| [`Rumik-Cusco.svg`](Rumik-Cusco.svg)                         | `d78f411c93d13e019de60111ced9694aa5d1f5b2c7b16f4e9a451d2b21c8b995` | Display mark (`> 32 px`) on light backgrounds (`#181816`)                             |
| [`Rumik-Cusco-Claro.svg`](Rumik-Cusco-Claro.svg)             | `d8d34dfb716d6210ef8aedd71b4c9bba03c2d20331c7bd31c39032503be3470b` | Display mark (`> 32 px`) on dark backgrounds (`#E6E6E3`)                              |
| [`Rumik-Cusco-Micro.svg`](Rumik-Cusco-Micro.svg)             | `5660d92dddfbd7cb65ef0c7c9a01155f84285504027e0256a6542dab48508161` | Optically tuned micro mark (`<= 32 px`) on light backgrounds (`#181816`)              |
| [`Rumik-Cusco-Micro-Claro.svg`](Rumik-Cusco-Micro-Claro.svg) | `9875f6e1bdff52105cacf51af740e5703117aa5756116a2d1298ce0da03928be` | Optically tuned micro mark (`<= 32 px`) on dark backgrounds (`#E6E6E3`)               |
| [`Rumik-Cusco-AppIcon.svg`](Rumik-Cusco-AppIcon.svg)         | generated                                                          | 1024×1024 black-stone tile (`#141413` on `#E6E6E3`) used to build Tauri desktop icons |
| [`Rumik-Cusco-Animado.svg`](Rumik-Cusco-Animado.svg)         | `66391ea62b52049425f5f5a327ee04b54d68833581b4f74f6aebcb358e031ac3` | Self-contained 6.6 s SMIL SVG animation (used on the web landing hero)                |
| [`Rumik-Cusco.mp4`](Rumik-Cusco.mp4)                         | `b6176e7baaf49c948d6eea4e2afadce3c9b61d2cb1facdfd5a3c65c59b93c8d8` | Rendered MP4 video version for social/product demos                                   |

## Where these assets are wired

- **Shared React component:** `RumikMark` in `@rumik/web-ui` (`packages/web-ui/src/components/rumik/rumik-mark.tsx`) renders the black-stone + crisp light-seam tile (`#141413` on `#E6E6E3`) and automatically switches between the micro geometry (`<= 32 px`) and full geometry (`> 32 px`).
- **Web app (`apps/fullstack-fn-and-convex`, `app.rumik.dev`):**
  - Static copies in `public/brand/` and the black-stone + light-seam favicon in `public/favicon.svg`.
  - Tab icons, declared in `src/routes/__root.tsx` in this order: `favicon.svg` first, then `favicon-32.png`, `favicon.ico` (32 px) and `apple-touch-icon.png` (180 px), all rasterized once from `favicon.svg` and committed. Safari does not reliably render SVG favicons and asks for `/favicon.ico` on its own, so the raster files are its fallback; browsers that render SVG use the first link. `public/_headers` only sets caching for `/assets/*`, so the icons are served by extension with their own content type. Regenerate the PNG and ICO files whenever `favicon.svg` changes.
- **Public site, docs & blog (`apps/web`, `rumik.dev`):**
  - Matching favicon set in `public/` (`favicon.svg`, `favicon-32.png`, `favicon.ico`, `apple-touch-icon.png`).
  - Hero animation embeds `src/assets/rumik-cusco-animado.svg` with theme adaptation (Obsidian & Paper), autoplay on mount, and a single `Replay` button.
- **Desktop app (`apps/desktop-tauri`):** generated `icon.icns`, `icon.ico`, `icon.png`, and PNG sizes in `src-tauri/icons/` via `tauri icon`.

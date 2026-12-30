---
title: Developer tools
description: Dev-build badge, per-device feature flags and the simulated onboarding replay on web and desktop
lastVerified: 2026-12-30
paths:
  - packages/domain/src/flags
  - packages/web-ui/src/lib/dev
  - packages/web-ui/src/components/rumik/dev
  - packages/web-ui/src/lib/settings/registry.ts
  - apps/fullstack-fn-and-convex/src/routes/__root.tsx
  - apps/fullstack-fn-and-convex/src/routes/dev
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/settings/developer.tsx
  - apps/fullstack-fn-and-convex/src/components/dev
  - apps/fullstack-fn-and-convex/src/components/settings/developer-page.tsx
  - apps/fullstack-fn-and-convex/src/lib/dev
  - apps/desktop-tauri/src/features/dev
  - apps/desktop-tauri/src/features/tabs/window-chrome.tsx
---

# Developer tools

## What it does

Only in dev builds (`import.meta.env.DEV`), on web and desktop, the app shows three things that never
reach production. A badge reading `DEV · <deployment>` is always visible: in the desktop title-bar
strip trailing the tab bar, and on the web floating bottom-right beside the React Query devtools
button. **Settings → Developer** holds one switch per declared feature flag (off by default, stored
per device) and a **Replay onboarding** button. The replay walks through the real first-run flow
from Welcome as an account with no workspaces, with simulated writes: nothing is created and links
do not navigate.

## How it works

- **Declare a flag:** add `{ id, label, description }` to `DECLARED` in
  `packages/domain/src/flags/index.ts` (exported as `@rumik/domain/flags`). The Developer page lists
  every entry by itself. No flag exists today, so the page starts with an explanation.
- **Read a flag:** call `useFeatureFlag("id")` from `@rumik/web-ui`; it is false without a provider,
  in production and when off. The switch page calls `useFeatureFlagSwitches()`.
- **Delete a flag:** remove the entry and the `useFeatureFlag` call. Stored values for unknown ids
  are ignored when read.
- **Store:** `FeatureFlagsProvider` takes the dev boolean from the app (`enabled`), because
  `packages/web-ui` is prebuilt and cannot read the app's `import.meta.env.DEV`. When enabled, the
  store keeps the enabled flag ids in `localStorage["rumik.dev.flags"]` and syncs across tabs via
  `storage` events; when disabled, every flag reads false and writes are no-ops.
- **Badge:** `DevBadge` takes the active Convex deployment URL (`env.VITE_CONVEX_URL` on web,
  `serverProfile.convexUrl` on desktop) and shows the deployment name (`deploymentLabel`: the
  subdomain for `*.convex.cloud`, else the host with port).
- **Developer page:** `visibleSettings` hides the `developer` page unless `developer: true`, set
  from `import.meta.env.DEV`; both apps route it to `DeveloperSettingsView`.
- **Replay:** `OnboardingReplay` renders the unchanged `OnboardingFlowView` with fake actions
  (in-memory workspace and team ids, a fixed fake invite token, a `replay.rumik.invalid` origin) and
  captures link clicks to show a notice. Web: `/dev/onboarding` (outside auth, `from` slug returns
  to that workspace's Developer page); in production the route throws `notFound` and its page is
  lazy-dev-only. Desktop: an overlay over the still-mounted app body (the body and the strip's tab
  slot and Settings button become `inert`; tab and editor state survive, Escape or Exit closes it),
  closed when a join link or invite changes the pre-session screen.
- **Production:** routes and pages are `import.meta.env.DEV`-gated lazy or `notFound()`, so none of
  the badge, Developer view, flag UI or replay ships in production bundles.

## Decisions

- **Flags live in code and per device, off in production:** one declared list in
  `packages/domain/src/flags` makes a flag appear in the Settings switches by itself, and
  `localStorage` keeps the value on the device with no backend change. _Rejected:_ server-side flags
  or environment variables. _Reopen when:_ a flag must reach a real customer or change without a
  release.
- **The replay simulates writes over the real onboarding view and stops links:** the real
  `OnboardingFlowView`/`StepForm` are reused unchanged, with fake actions and an intercepted link
  click, so the flow stays exercised without touching Convex. _Rejected:_ real writes, which leave
  junk workspaces behind. _Reopen when:_ the replay needs to test a flow the real view cannot run
  with callbacks.
- **The badge names the Convex deployment, not just `DEV`:** a dev build can point at production,
  so the deployment matters as much as the dev marker. _Rejected:_ a bare `DEV` pill. _Reopen when:_
  dev builds can no longer point at a production deployment.
- **The app passes the dev boolean to `web-ui`:** `packages/web-ui` is prebuilt, so reading
  `import.meta.env.DEV` inside it would freeze the value of its own build instead of the app's.
  _Rejected:_ reading `import.meta.env.DEV` inside shared components. _Reopen when:_ `web-ui` stops
  shipping prebuilt.

## Gotchas

- The desktop replay closes when the pre-session screen or pending invite changes, because an
  incoming join link takes over the pre-session slot and must not be trapped under the overlay.
- `DeveloperSettingsView` is rendered by both apps with the same registry entry; a new dev-only
  Settings page needs `devOnly: true` and `developer` on the viewer, or production shows its nav row.

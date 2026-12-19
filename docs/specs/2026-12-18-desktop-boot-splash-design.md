# Desktop boot: splash, skeleton and a sign-in that does not wait

- **Status:** GSD, built in one PR (2026-12-18). Tracker issue: [NIW2-997](https://linear.app/niway/issue/NIW2-997/desktop-boot-splash-app-skeleton-and-a-sign-in-that-does-not-wait-on).
- **Parent:** [desktop-tauri](../features/desktop-tauri.md) (Accounts and sync, Servers and browser sign-in). The design reference is the "Desktop boot" prototype of the design system project; where this page and the feature doc differ once it ships, the feature doc is right.

## Summary (one minute)

Opening the desktop app signed out showed a black window, a bare "Loading…" in the top-left corner, then a sign-in card that popped in with a blurry logo, a `Server: …convex.site` debug line and a raw `http://localhost:3004/auth/signup` row. Every wait now has a face: a **splash** (the Rumik mark on the theme background), an **app-shell skeleton** when we know a session exists, or a quiet status line that names the server we wait for. Nothing waits on the network to decide that nobody is signed in.

Boot, in order:

1. The native window already paints the dark theme background (and the Rust core re-paints it light for a light OS), so there is no black frame before the webview.
2. The webview shows the splash while the server runtime opens (`ServerSessionProvider`) and while the account gate decides.
3. The gate decides from what is local: the keychain slot says there is no session, so the sign-in card fades in at once; a stored session plus a remembered profile shows the shell skeleton; a stored session with no profile keeps the splash.
4. A stored session whose server stays silent adds "Reaching <server>…" under the mark at 600 ms and the unreachable card at 3 s.

| #   | Decision                                                                                                                      | Why                                                                                                                                           | Reopen when                                                                     | Lands in                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | One `BootSplash`, never bare "Loading…" text                                                                                  | Your call. The corner text read as a crash; one mark, centered, on the theme background is the same frame for every wait                      | A wait needs to say more than a server name                                     | [desktop-tauri](../features/desktop-tauri.md)         |
| 2   | Sign-in shows as soon as the keychain says there is no session and no remembered profile exists                               | The keychain read is local and already finished before the gate mounts. Rejected: waiting for the socket or the 3 s offline timer to find out | A session can exist outside the keychain slot                                   | [desktop-tauri](../features/desktop-tauri.md)         |
| 3   | A remembered profile with a stored session shows an app-shell skeleton; anything else shows the splash                        | A skeleton promises a workspace; showing it to someone about to see sign-in is a lie. Rejected: a skeleton on every launch                    | The skeleton drifts from the real shell geometry                                | [desktop-tauri](../features/desktop-tauri.md)         |
| 4   | Unreachable server: status line at 600 ms, `GateProblem` at 3 s (was 10 s); "Work offline" only when a replica exists         | Your call. A silent server named within 3 s beats 10 s of nothing. The wait is a constant, `ACCOUNT_LOAD_TIMEOUT_MS`                          | A healthy server on a slow link is cut off at 3 s (then restore a longer limit) | [desktop-tauri](../features/desktop-tauri.md)         |
| 5   | Window background is native (`backgroundColor` in `tauri.conf.json` plus `set_background_color` from the resolved theme)      | Simpler than `visible: false` plus a show call, which needs a window permission and a hang guard if the webview never paints                  | The webview needs a hidden start for another reason                             | [desktop-tauri](../features/desktop-tauri.md)         |
| 6   | The sign-in mark is the full paths at 40 px with no box; the server is a quiet pill; sign-up is a link that opens the browser | `RumikMark size={22}` used the micro paths inside a box and blurred; the debug line and raw URL are not copy for a person                     | Never                                                                           | [desktop-tauri](../features/desktop-tauri.md)         |
| 7   | `Skeleton` gets a shimmer that is static under `prefers-reduced-motion`                                                       | One skeleton for web and desktop, so the pulse and the boot skeleton agree                                                                    | Never                                                                           | [web-ui-and-tokens](../features/web-ui-and-tokens.md) |
| 8   | The pre-session screens stay English, like the rest of `features/account` and `features/servers`                              | Localizing one card while its neighbors stay English gives a mixed-language screen; it needs one pass over the whole pre-session surface      | The pre-session surface is localized in one pass                                | [desktop-tauri](../features/desktop-tauri.md)         |

## Open questions

None blocking. The skeleton's board shape is fixed (three columns, a few cards), not read from the replica: the replica is not open yet when the skeleton shows.

## Out of scope

Reading the last board layout from the replica; localizing the pre-session surface; a Tauri `visible: false` start.

## Acceptance criteria

- AC1: The gate and the session provider render no bare "Loading…" text.
- AC2: With a hydrated keychain slot that holds no session, no remembered profile, and a server that never connects, the sign-in card shows without waiting for the socket or 3 s.
- AC3: With a stored session and a remembered profile the gate shows the app-shell skeleton while it opens the account, then the workspace.
- AC4: With a stored session and a silent server the gate names the server at 600 ms and shows the unreachable card at 3 s, with Try again, Change server and (only with a remembered profile) Work offline.
- AC5: `tauri.conf.json` sets the window `backgroundColor`; the Rust core re-sets it from the resolved theme.
- AC6: The sign-in mark is 40 px with full paths and no box; the server is a pill (status dot, short host, Change) with the full URL in its title; sign-up is "New here? Create an account" and a copy icon button.
- AC7: `Skeleton` shimmers, and is static under reduced motion; the splash assembly is disabled under reduced motion.
- AC8: `bun run verify` and `verify:rust` pass.

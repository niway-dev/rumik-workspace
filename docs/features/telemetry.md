---
title: Telemetry
description: Error tracking, server logs and product events of the web app, sent to PostHog through the app's own address, and off unless a deployment sets a key
lastVerified: 2027-01-02
paths:
  - apps/fullstack-fn-and-convex/src/lib/telemetry/
  - apps/fullstack-fn-and-convex/src/lib/security/worker.ts
  - apps/fullstack-fn-and-convex/src/server.ts
  - apps/fullstack-fn-and-convex/.env.schema
  - .github/workflows/deploy-production.yml
---

# Telemetry

## What it does

With `VITE_POSTHOG_KEY` set, the web app reports to PostHog:

- **Errors in the browser:** uncaught errors and promises, the error screen of a route, failed
  queries, Convex mutations and actions that fail on the server, and failures the sync engine
  recovered from (level `warning`).
- **Errors in the Worker:** an exception, and one log line for each answer of 500 or more, with the
  area (`/api/auth/sign-up`, `/w`), method, status and duration.
- **Product events:** `$pageview` by route template, `sign_up_completed` and `workspace_created`.

Without a key, as on a self-hosted server, nothing is installed, downloaded or sent.

## How it works

- `startTelemetry` (`src/lib/telemetry/index.ts`) runs when the browser builds its router. It
  listens at once, keeps up to 100 reports in memory, and loads `sink.ts`, which holds the PostHog
  client, when the browser is idle.
- The browser posts to `/relay/batch` on the app's own address. The Worker checks the method,
  origin, size (1 MB, counted while it reads) and project key, then passes the body on without
  cookies or the visitor's address. These checks stop other sites and large bodies, not a script
  that copies a browser's headers: the key is public, and such a script could send the same
  invented events straight to PostHog. Treat the numbers as indicative, never as proof of an
  account or a payment.
- `reportError(error, { source })` is the one call for a failure nobody expected, and
  `logWarning(message, detail)` for one the app recovered from. Both are safe with telemetry off.
  A `ConvexError` (a limit, a validation), an aborted request, an extension's error and a network
  failure while offline are not reported. One page load sends at most 50 errors.
- A Convex failure is grouped by function name and carries the request ID, which finds the full
  error in the logs of the Convex dashboard.
- **Source maps:** the production deploy builds with `SOURCE_MAPS=true`, uploads the maps with
  `hog`, and deletes every `.map` before publishing. Without the upload key no map is built.
- The variables are in [env-config](env-config.md).

## Privacy

- `scrub.ts` replaces emails, links, quoted text and the variable parts of app paths in every
  report, in the browser before it is sent; the relay does not clean bodies again. The
  only quotes that stay are the code names in the browser's own messages (`(reading 'title')`,
  `Failed to execute 'insertBefore' on 'Node'`). Addresses are sent as the route template
  (`/w/$slug/issues/$issueKey`).
- A signed-in person is identified by their account ID only. Nothing is stored in the browser: no
  cookie and no local storage. There is no session recording and no click capture.
- Global Privacy Control or Do Not Track leaves only error reports, without the account ID.
- `privacy-content.tsx` states all of this. Change both together.

## Decisions

- **One PostHog organization for Rumik, separate from the owner's other products:** billing, the
  free allowance and access are per organization, so another product cannot use up Rumik's
  allowance. _Rejected:_ one project in a shared organization. _Reopen when:_ several products need
  one joint bill.
- **Reports go through the app's own address:** ad blockers stop PostHog's hosts, and the content
  policy stays closed to other sites. _Rejected:_ a direct connection from the browser.
  _Reopen when:_ the relay is a visible share of Worker requests.
- **The small client, `posthog-js-lite`, loaded late:** the app needs events and errors only, and
  the full client brings recording and click capture that must stay off. _Reopen when:_ the product
  needs feature flags or surveys.
- **Failed Convex writes are caught once, on the client object, not at each call:** every mutation
  and action of the app is covered, including the ones added later. _Rejected:_ a wrapper that each
  call site must remember to use. _Reopen when:_ Convex offers its own hook for failed calls.
- **Nothing is stored in the browser:** no cookie notice is needed for it. The cost is that a
  person who is not signed in counts as new on each page load, so visits before sign-in are an upper
  bound. _Reopen when:_ the sign-up funnel needs returning visitors.
- **A failed map upload does not stop a release:** it costs readable stack traces for that version,
  while a blocked release can hold back a fix. The deletion of the maps does stop it.
- **`hog` runs with `bunx` at a pinned version, only in the deploy:** it is a binary of more than
  100 MB that no developer install needs.

## Gotchas

- A Worker refuses its `fetch` when a library calls it as a method of its own object. `server.ts`
  passes a wrapper; without it every server report is lost in silence.
- A `DOMException`, such as an aborted request, is not an `Error` in every browser, so it is
  recognized by its name.
- The router announces no navigation for the first page, because it came rendered from the server,
  so `startTelemetry` counts that one itself.
- The SQLite worker (`open-opfs-replica.ts`) writes to the console only. Its failures are reported
  when they reach the page.
- `sign_up_completed` counts the email form. A Google sign-up leaves the page and is not counted;
  count accounts in Convex for an exact number.

## Not covered yet

- The desktop app, which has no error reporting.
- Errors inside Convex that no browser waits for (scheduled functions, HTTP routes such as
  `/agent/v1`): read them in the Convex dashboard.

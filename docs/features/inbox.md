---
title: Inbox and notifications
description: Scoped per-recipient notifications, server-side emission from issues, comments and agent leases, the replica hooks, and the Inbox screen and Home blocks on Web and Desktop
lastVerified: 2026-12-31
paths:
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/convex/lib/rootKinds.ts
  - packages/convex-api/convex/lib/policy.ts
  - packages/convex-api/convex/lib/feedAccess.ts
  - packages/convex-api/convex/lib/guard.ts
  - packages/convex-api/convex/lib/functionClasses.ts
  - packages/convex-api/convex/lib/validators.ts
  - packages/convex-api/convex/model/notifications.ts
  - packages/convex-api/convex/model/issues.ts
  - packages/convex-api/convex/model/children.ts
  - packages/convex-api/convex/model/leases.ts
  - packages/convex-api/convex/notifications.ts
  - packages/convex-api/convex/issues.ts
  - packages/domain/src/sync/notifications.ts
  - packages/application/src/sync/entity-tables.ts
  - packages/sync-react/src/inbox.ts
  - packages/web-ui/src/components/rumik/inbox-view.tsx
  - packages/web-ui/src/components/rumik/home-view.tsx
  - packages/web-ui/src/components/rumik/home-blocks.tsx
  - packages/web-ui/src/components/rumik/rail.tsx
  - packages/web-ui/src/lib/navigation/areas.ts
  - packages/web-ui/src/lib/navigation/area-panel.ts
  - packages/domain/src/shortcuts/catalog.ts
  - apps/fullstack-fn-and-convex/src/components/inbox/inbox-screen.tsx
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/inbox.tsx
  - apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx
  - apps/desktop-tauri/src/features/inbox/desktop-inbox-screen.tsx
  - apps/desktop-tauri/src/features/issues/desktop-shell.tsx
  - apps/desktop-tauri/src/features/tabs/desktop-location.ts
  - apps/desktop-tauri/src/features/nav/desktop-nav.ts
  - apps/desktop-tauri/src/features/tabs/tab-title.ts
---

# Inbox and notifications

## What it does

Every member has a private Inbox of work that is waiting on them or changing on issues they follow. A notification is created by the server in the same mutation as the issue, comment or lease change; the recipient marks it read/unread, archives it, and sees an unread dot on the rail whose count stays in its accessible name. The Inbox is a first-class rail area on Web and Desktop, with **All**, **Unread**, **Waiting on you** and **Subscribed** filters, **Mark all read**, row actions, and `J`/`K`/`E`/`U` navigation. Home shows unread **Waiting on you** and **Subscribed** blocks that link to Inbox and open the issue.

## How it works

- **The table.** `notifications` is a synced root row (`ROOT_KINDS.notification`, `ENTITY_TABLES.notification`, `BOOTSTRAP_TABLES.user`) always in `user:<recipientMemberId>`: `id`, `workspaceId`, `scopeKey`, `rev`, `createdAt`, `updatedAt`, `archivedAt`, `createdBy`, `recipientMemberId`, `actorMemberId?`, `actorAgentName?`, `kind` (`assigned`, `mentioned`, `commented`, `status_changed`, `agent_lease`), `bucket` (`waiting`, `subscribed`), `issueId`, `teamId`, `issueKey?`, `issueTitle`, `preview?`, `readAt?`. The closed kinds and buckets also live in `@rumik/domain/sync` (`NOTIFICATION_KINDS`, `NOTIFICATION_BUCKETS`).
- **Policy and isolation.** `lib/policy.ts` uses `rule` mode: only the recipient member reads, inserts or modifies their own row, the issue's team must still be readable by them (`owner`/`admin`, or a live team membership), and an agent is always refused (`reason: "agent"`). Server emission runs through `Sys.insertNotification` (the raw db, like the member/access bookkeeping) so an actor can notify someone else without gaining access to their Inbox. `notifications:*` public functions and `model/notifications:*` are `governance` in `lib/functionClasses.ts`; every operation starts with `requireMemberActor`.
- **What emits.**
  - `issues:createIssue` / `issues:updateIssue`: assigning an issue to another active member (`assigned`, `waiting`); changing status when the issue has an assignee or creator other than the actor (`status_changed`, `subscribed`, to those stakeholders).
  - `comments:addComment`: the issue's assignee and creator, and every active member the comment mentions who can read the issue's team, except the actor; `commented` / `subscribed`, or `mentioned` / `waiting` for the people mentioned. A mention is a picked link (`rumik-member:<id>`), a typed `@username` outside code fences and code spans, or, for the assignee and creator only, `@<displayName>` at a word boundary. At most 20 people per comment are notified by link or username. Doc comments do not emit.
  - `leases`: an agent's lease claim and release (and a member force release) on an assigned issue (`agent_lease`, `waiting`); the preview distinguishes `Claimed the lease`, `Released the lease` and, for a force release, `Stopped <agent>'s lease`. A member force release is attributed to that member and never carries `actorAgentName`.
  - The acting member (for an agent, its delegating member) is never notified about their own action, and unknown, inactive or removed recipients are skipped. A recipient must still be able to read the issue's team (a live team member, or a workspace owner/admin); losing team access stops new notifications for that team's issues so later titles and comment previews do not leak into the former member's `user:` scope.
- **Read/archive writes.** `notifications:markRead`, `markUnread`, `markAllRead` and `archiveNotification` are guarded mutations; each is idempotent by `operationId` and appends `update` or `archive` operations on the recipient's `user:` scope (mark read sets `readAt`, mark unread clears it with a `null` patch, archive sets `archivedAt`). A successful no-op also records its `operationId` as an `update` operation on a root clients already hold (at its current rev, so clients skip it without a hydration fetch), so a retry after another device changed the row replays instead of applying the change again. `markAllRead` takes optional `notificationIds` (at most 100 per call) or scans at most 100 unread rows when ids are omitted, returning `{ updated, hasMore }`; it writes one operation per changed row with the caller's `operationId` on the first and `<operationId>:<id>` on the rest, and an empty call records a marker on the scope's first notification row or, when the scope has none, on the workspace row at rev 0 whose rev is already passed on every client. A replay writes nothing.
- **Replica hooks (`@rumik/sync-react`).** `useInbox()` returns `{ ready, items, unreadCount, waitingOnYou, subscribed }`: non-archived rows newest first, with actor/agent name, team key and issue key resolved from the replica, filtered to teams the member can still read (`owner`/`admin` or a warm team scope) and live team rows; `waitingOnYou` and `subscribed` are the unread slices for Home. `useNotificationActions()` queues the four writes through `engine.write` with optimistic rows; `markAllRead` sends unread ids in chunks of 100, enqueuing each chunk's `notifications:markAllRead` mutation before applying its local read rows and touching the reader, so a failed write never leaves locally read rows with no outbox item.
- **UI.** `InboxView` (`@rumik/web-ui`) is the shared presentational screen: filter tabs, Mark all read, unread dot, actor/kind/issue key/title/preview/time-ago, row actions (`Mark read`/`Mark unread`, `Archive`), click-to-open issue, keyboard `J`/`K`/`E`/`U`, and clear empty states. `Rail` accepts optional `badges` per area and a localized `badgeLabel`, shows an unread dot for Inbox while its count is positive with that count in its accessible name, keeps the Docs amber unpublished count, and reads its tooltip keys from the shortcut catalog. Web mounts the route `/w/$slug/inbox` (route tree regenerated, Start `Register` footer kept), `G B` and the Inbox panel; Desktop adds `{ kind: "inbox" }` to `DesktopLocation`, tab title, nav matrix, panel and screen, and keeps old stored tabs readable (same version 2 envelope).
- **Home.** `HomeView` draws **Waiting on you** and **Subscribed** from unread Inbox items, each with a link to Inbox and click-to-open the issue; both apps wire it from `useInbox()`.

## Contracts

- Convex: `notifications:markRead`, `markUnread`, `markAllRead`, `archiveNotification`; model `emitNotification` and the four operations. `notifications` is in `ROOT_KINDS`, `ENTITY_TABLES`, `BOOTSTRAP_TABLES.user` and `policy`.
- Sync: adding `notifications` to `ENTITY_TABLES` makes the existing rewrite-based schema guard backfill a warm scope once; `LEGACY_SYNCED_TABLES` is not edited and no SQL migration is needed because replica rows are generic.
- UI: `useInbox`, `useNotificationActions`, `InboxView`, `HomeView` waiting/subscribed blocks, `Rail.badges`, `go-inbox` (`G B`), `inbox` area and panel target.

## Decisions

- **Notifications are a scoped root row in the recipient's `user:<memberId>` scope.** One recipient per row gives isolation, per-member sync and offline reads without a new scope kind. _Rejected:_ a workspace-scope notification table filtered on read (every member would receive every row and need a client filter). _Reopen when:_ notifications must fan out to a team or role instead of one member.
- **The policy is recipient-only `rule` mode, with server emission through the raw db.** An actor may notify another member (or an agent action may notify its assignee) without the actor gaining read or write access to the recipient's Inbox; agents are always denied. Read and write rules also require current access to the issue's team, so removing a member from a team hides that team's notifications from guarded `ctx.db` reads and `bootstrapScope`, while already-delivered rows stay stored and reappear if access returns. `syncPull` delivers every operation of such a row as an `exit` ([scoped-sync](scoped-sync.md#decisions)); `useInbox` still filters by readable teams, for rows a replica already held before the removal. _Rejected:_ allowing cross-recipient inserts through `ctx.db` (would make the recipient rule depend on the caller's intent); deleting or archiving rows on team removal (extra writes on every membership path and lost history). _Reopen when:_ emission moves out of guarded mutations and a system actor owns it, or a removed member must never recover old rows when re-added.
- **Emission lives in the triggering mutation, never a scheduled fan-out.** A create/update/comment/lease and its notification commit or roll back together. _Rejected:_ a cron or second mutation (can lose or duplicate an event). _Reopen when:_ events need external delivery or fan-out beyond one recipient.
- **A comment mentions a member by id or by username, and the display name still counts for the assignee and creator.** `commentMentions` (`@rumik/domain/people`) reads picked links and typed `@username`s outside code, so a comment written by an agent or the CLI notifies like one written in the app. The name match stays because older clients and agents write `@Name`, and it cannot reach anyone else. An unknown id or username notifies nobody, and the sender is not told. _Rejected:_ matching the display name of every member (two people can share one, and a common first name would notify strangers), a mentions field on `addComment` (every client and agent would have to fill it). _Reopen when:_ doc comments must notify, or names stop being written as mentions.
- **`markAllRead` is bounded in chunks of 100 ids with derived per-row operation ids, and empty calls use a real root marker.** The client loops over chunks; an id-less call scans at most 100 unread rows and returns `hasMore`. No-op markers sit on the scope's first notification row (at its current rev) or, on a scope with no rows, on the workspace row at rev 0, so clients skip them without hydrating a nonexistent root. **Your call.** _Rejected:_ an unbounded `.collect()` and per-row writes (a large backlog can exceed Convex mutation limits); a fake notification root (every device pays a fetch). _Reopen when:_ Convex limits rise or the client can stream paginated mark-all progress.
- **No retention cap or pruning in this change.** Archived rows stay in the replica and every live notification stays. **Your call.** _Rejected:_ a server cleanup job without a stated retention policy. _Reopen when:_ Inboxes grow enough to affect bootstrap size or cost.
- **An agent action records `actorAgentName` and the delegating member as `actorMemberId`; self-suppression compares the delegating member.** The actor is the human behind the agent; their own action never notifies them. Lease notifications keep the `agent_lease` kind but carry `Claimed the lease` / `Released the lease` previews, and a member force release is attributed to that member with `Stopped <agent>'s lease`, never to the stopped agent. **Your call.** _Rejected:_ treating the agent as a separate recipient-targetable actor; adding a second kind for releases (outside the closed kind list). _Reopen when:_ members want to be notified about their own agent's work, or lease events need separate kinds for filtering.
- **Inbox is a rail area on both apps with `G B`, an unread dot (with the count in its accessible name) and a panel row; Home shows unread Waiting on you and Subscribed.** This reopens the earlier "Inbox is not part of the navigation" decision now that the notification model exists. _Rejected:_ a Home-only Inbox with no rail entry. _Reopen when:_ the rail is crowded or Inbox belongs under Home.
- **Desktop copy is localized in `@rumik/i18n`; web uses the English defaults from the shared components.** Desktop base pages are localized, the web is English-only. _Rejected:_ hard-coded desktop strings. _Reopen when:_ the web gains localization.

## Gotchas

- **`markAllRead` operations share one id only for the first row.** The first changed row receives the caller's `operationId`; the rest receive `<operationId>:<rowId>`. A client retry must reuse the same `operationId`.
- **The actor is not the recipient.** Never use the caller's guarded `ctx.db` to insert a notification for someone else; use `ctx.sys.insertNotification` (raw db) from `emitNotification`.
- **Code indented by four spaces is read as prose.** An `@username` in it notifies, although the comment shows it as code. Fences (backticks or `~~~`) and code spans never notify.
- **A name is not a username.** `@Ana Ruiz` typed by hand notifies Ana only when she is the issue's assignee or creator; `@ana.ruiz`, or picking her from the list, always does.
- **The desktop stored-tabs envelope stays version 2.** `inbox` is parsed by `parseLocation`; older builds keep their own v2 key and simply cannot open an Inbox location until upgraded.
- **Team access is checked on emission, and by the policy and client on read.** Emission skips a recipient who cannot read the issue's team (including archived `teamMembers` rows and admins/owners); the policy read rule hides old rows for a removed membership from guarded `ctx.db` reads and `bootstrapScope`, and `syncPull` delivers every operation of such a row as an `exit` (see [scoped-sync](scoped-sync.md#decisions)), so a replica that pulls it holds nothing. A row a replica already held before the removal gets no new operation, so `useInbox` still filters it out. A member who returns to the team gets the rows again from the next bootstrap or the next change of the row: a cursor that already passed the exits does not go back.
- **No-op and empty `markAllRead` operations are markers on real roots.** Per-row no-ops sit on the row at its current rev; an empty `markAllRead` sits on the scope's first notification row or, with no rows at all, on the workspace root at rev 0. Clients skip both without a hydration fetch, while a retry still cannot consume a new notification or reapply a read state.

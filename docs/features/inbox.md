---
title: Inbox and notifications
description: Scoped per-recipient notifications, server-side emission from issues, comments and agent leases, the replica hooks, and the Inbox screen and Home blocks on Web and Desktop
lastVerified: 2026-12-20
paths:
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/convex/lib/rootKinds.ts
  - packages/convex-api/convex/lib/policy.ts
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
  - packages/web-ui/src/lib/shortcuts/definitions.ts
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

Every member has a private Inbox of work that is waiting on them or changing on issues they follow. A notification is created by the server in the same mutation as the issue, comment or lease change; the recipient marks it read/unread, archives it, and sees a count on the rail. The Inbox is a first-class rail area on Web and Desktop, with **All**, **Unread**, **Waiting on you** and **Subscribed** filters, **Mark all read**, row actions, and `J`/`K`/`E`/`U` navigation. Home shows unread **Waiting on you** and **Subscribed** blocks that link to Inbox and open the issue.

## How it works

- **The table.** `notifications` is a synced root row (`ROOT_KINDS.notification`, `ENTITY_TABLES.notification`, `BOOTSTRAP_TABLES.user`) always in `user:<recipientMemberId>`: `id`, `workspaceId`, `scopeKey`, `rev`, `createdAt`, `updatedAt`, `archivedAt`, `createdBy`, `recipientMemberId`, `actorMemberId?`, `actorAgentName?`, `kind` (`assigned`, `mentioned`, `commented`, `status_changed`, `agent_lease`), `bucket` (`waiting`, `subscribed`), `issueId`, `teamId`, `issueKey?`, `issueTitle`, `preview?`, `readAt?`. The closed kinds and buckets also live in `@rumik/domain/sync` (`NOTIFICATION_KINDS`, `NOTIFICATION_BUCKETS`).
- **Policy and isolation.** `lib/policy.ts` uses `rule` mode: only the recipient member reads, inserts or modifies their own row, and an agent is always refused (`reason: "agent"`). Server emission runs through `Sys.insertNotification` (the raw db, like the member/access bookkeeping) so an actor can notify someone else without gaining access to their Inbox. `notifications:*` public functions and `model/notifications:*` are `governance` in `lib/functionClasses.ts`; every operation starts with `requireMemberActor`.
- **What emits.**
  - `issues:createIssue` / `issues:updateIssue`: assigning an issue to another active member (`assigned`, `waiting`); changing status when the issue has an assignee or creator other than the actor (`status_changed`, `subscribed`, to those stakeholders).
  - `comments:addComment`: the issue's assignee and creator, except the actor; `commented` / `subscribed`, or `mentioned` / `waiting` when the comment body mentions `@<displayName>` at a word boundary. Doc comments do not emit.
  - `leases`: an agent's lease claim and release (and a member force release) on an assigned issue (`agent_lease`, `waiting`); `actorAgentName` holds the agent's name.
  - The acting member (for an agent, its delegating member) is never notified about their own action, and unknown, inactive or removed recipients are skipped. A recipient must still be able to read the issue's team (a live team member, or a workspace owner/admin); losing team access stops new notifications for that team's issues so later titles and comment previews do not leak into the former member's `user:` scope.
- **Read/archive writes.** `notifications:markRead`, `markUnread`, `markAllRead` and `archiveNotification` are guarded mutations; each is idempotent by `operationId` and appends `update` or `archive` operations on the recipient's `user:` scope (mark read sets `readAt`, mark unread clears it with a `null` patch, archive sets `archivedAt`). A successful no-op also records its `operationId` as an `update` operation so a retry after another device changed the row replays instead of applying the change again. `markAllRead` updates only live unread rows; it writes one operation per changed row with the caller's `operationId` on the first and `<operationId>:<id>` on the rest, records a no-op operation when nothing was unread, and a replay writes nothing.
- **Replica hooks (`@rumik/sync-react`).** `useInbox()` returns `{ ready, items, unreadCount, waitingOnYou, subscribed }`: non-archived rows newest first, with actor/agent name, team key and issue key resolved from the replica; `waitingOnYou` and `subscribed` are the unread slices for Home. `useNotificationActions()` queues the four writes through `engine.write` with optimistic rows; `markAllRead` enqueues its one `notifications:markAllRead` mutation before applying the local read rows and touching the reader, so a failed write never leaves locally read rows with no outbox item.
- **UI.** `InboxView` (`@rumik/web-ui`) is the shared presentational screen: filter tabs, Mark all read, unread dot, actor/kind/issue key/title/preview/time-ago, row actions (`Mark read`/`Mark unread`, `Archive`), click-to-open issue, keyboard `J`/`K`/`E`/`U`, and clear empty states. `Rail` accepts optional `badges` per area; the Inbox icon shows its unread count when positive. Web mounts the route `/w/$slug/inbox` (route tree regenerated, Start `Register` footer kept), `G B` and the Inbox panel; Desktop adds `{ kind: "inbox" }` to `DesktopLocation`, tab title, nav matrix, panel and screen, and keeps old stored tabs readable (same version 2 envelope).
- **Home.** `HomeView` draws **Waiting on you** and **Subscribed** from unread Inbox items, each with a link to Inbox and click-to-open the issue; both apps wire it from `useInbox()`.

## Contracts

- Convex: `notifications:markRead`, `markUnread`, `markAllRead`, `archiveNotification`; model `emitNotification` and the four operations. `notifications` is in `ROOT_KINDS`, `ENTITY_TABLES`, `BOOTSTRAP_TABLES.user` and `policy`.
- Sync: adding `notifications` to `ENTITY_TABLES` makes the existing rewrite-based schema guard backfill a warm scope once; `LEGACY_SYNCED_TABLES` is not edited and no SQL migration is needed because replica rows are generic.
- UI: `useInbox`, `useNotificationActions`, `InboxView`, `HomeView` waiting/subscribed blocks, `Rail.badges`, `go-inbox` (`G B`), `inbox` area and panel target.

## Decisions

- **Notifications are a scoped root row in the recipient's `user:<memberId>` scope.** One recipient per row gives isolation, per-member sync and offline reads without a new scope kind. _Rejected:_ a workspace-scope notification table filtered on read (every member would receive every row and need a client filter). _Reopen when:_ notifications must fan out to a team or role instead of one member.
- **The policy is recipient-only `rule` mode, with server emission through the raw db.** An actor may notify another member (or an agent action may notify its assignee) without the actor gaining read or write access to the recipient's Inbox; agents are always denied. Emission also checks the recipient can still read the issue's team. _Rejected:_ allowing cross-recipient inserts through `ctx.db` (would make the recipient rule depend on the caller's intent). _Reopen when:_ emission moves out of guarded mutations and a system actor owns it.
- **Emission lives in the triggering mutation, never a scheduled fan-out.** A create/update/comment/lease and its notification commit or roll back together. _Rejected:_ a cron or second mutation (can lose or duplicate an event). _Reopen when:_ events need external delivery or fan-out beyond one recipient.
- **Mention detection is a case-insensitive boundary match on `@<displayName>` for the issue's assignee and creator.** No Markdown mention parser dependency on the server. **Your call.** _Rejected:_ reusing the doc mention link syntax for comments. _Reopen when:_ comments support real mention links or mention anyone in the workspace.
- **`markAllRead` is one mutation with derived per-row operation ids.** One outbox item from the UI and a valid root operation for every changed row; a replay finds the caller's first operation and stops. **Your call.** _Rejected:_ one mutation per notification (many outbox items; a partial replay). _Reopen when:_ per-row operation ids need client isolation.
- **No retention cap or pruning in this change.** Archived rows stay in the replica and every live notification stays. **Your call.** _Rejected:_ a server cleanup job without a stated retention policy. _Reopen when:_ Inboxes grow enough to affect bootstrap size or cost.
- **An agent action records `actorAgentName` and the delegating member as `actorMemberId`; self-suppression compares the delegating member.** The actor is the human behind the agent; their own action never notifies them. **Your call.** _Rejected:_ treating the agent as a separate recipient-targetable actor. _Reopen when:_ members want to be notified about their own agent's work.
- **Inbox is a rail area on both apps with `G B`, an unread badge and a panel row; Home shows unread Waiting on you and Subscribed.** This reopens the earlier "Inbox is not part of the navigation" decision now that the notification model exists. _Rejected:_ a Home-only Inbox with no rail entry. _Reopen when:_ the rail is crowded or Inbox belongs under Home.
- **Desktop copy is localized in `@rumik/i18n`; web uses the English defaults from the shared components.** Desktop base pages are localized, the web is English-only. _Rejected:_ hard-coded desktop strings. _Reopen when:_ the web gains localization.

## Gotchas

- **`markAllRead` operations share one id only for the first row.** The first changed row receives the caller's `operationId`; the rest receive `<operationId>:<rowId>`. A client retry must reuse the same `operationId`.
- **The actor is not the recipient.** Never use the caller's guarded `ctx.db` to insert a notification for someone else; use `ctx.sys.insertNotification` (raw db) from `emitNotification`.
- **Comments mention a display name, not a member id.** A mention only applies to the issue's assignee and creator; `@Name` matching another member or only a prefix of a longer name is not a mention.
- **The desktop stored-tabs envelope stays version 2.** `inbox` is parsed by `parseLocation`; older builds keep their own v2 key and simply cannot open an Inbox location until upgraded.
- **Team access is checked on emission, not on read of old rows.** The recipient's membership in the issue's team is re-checked for each new notification, while notifications already delivered before a removal stay in the recipient's Inbox.
- **No-op and empty `markAllRead` operations are markers.** They carry the consumed `operationId` (an empty `markAllRead` uses the member id as its root id at rev 0) so a later retry cannot consume a new notification or reapply a read state.

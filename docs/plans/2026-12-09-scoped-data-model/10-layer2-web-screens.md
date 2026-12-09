# 10 — Layer 2 web screens

Priority `P1` · Depends on `09` · Branch `feat/layer2-web-screens` · Spec layer 2

## Problem

Layer 2 must ship a thin web screen with the v5 components (owner's order). After issue 09 the
server can create workspaces, manage members and teams, invite and handle join requests, but a
person can only reach it through tests.

Verified on `92f921b` plus issues 02, 04, 08, 09:

- Web routes after issue 07: `__root.tsx`, `index.tsx`, `_authenticated.tsx` (renders `AppShell`,
  issue 04), `auth/login.tsx`, `auth/signup.tsx`, `api/auth/$.ts`.
- `src/router.tsx:11` creates the `ConvexQueryClient`; `@convex-dev/react-query` is a dependency
  (`package.json:15`), so `useQuery(convexQuery(api.x.y, args))` is available.
- Imports of the Convex API: the app depends on `@rumik/convex-api` (`package.json:17`), has no
  `paths` entry for it (`tsconfig.json` maps only `@/*`), and `packages/convex-api/package.json` has
  no `exports` map, so a subpath resolves to the file. Existing usage:
  `src/hooks/use-convex-todos.ts:4` is `import { api } from "@rumik/convex-api/convex/_generated/api"`
  (the file is deleted in issue 07; copy the line). `convex` is a dependency (`package.json:30`,
  version `1.51.0`, root `package.json:23`).
- `ConvexError` is exported from `convex/values` (`convex@1.51.0`,
  `dist/esm-types/values/index.d.ts:16` re-exports `errors.d.ts`, whose class at `:3-8` has
  `data: TData`). Issue 07's `appError` throws `ConvexError({ code, message })`.
- Router: `@tanstack/react-router` is `^1.141.1` in `package.json:25`, and `bun.lock` resolves it to
  `1.158.4`. APIs used: `createFileRoute` with `validateSearch`, `Route.useSearch()`,
  `Route.useParams()`, `<Navigate>`, `Link`, `redirect` (all as `auth/login.tsx:1,56-60` already
  does for the first and last).
- Session in the browser: `src/hooks/use-session.ts:10` exports `useSession()` returning
  `{ session, isPending, error, refetch }` (`session` is `null` when signed out). `invite/$token`
  sits outside `_authenticated`, so it cannot read `context.isAuthenticated` for its own state;
  it calls `useSession()` and treats `isPending` as loading.
- After sign-in, `src/components/sign-in-form.tsx:37` and `src/components/sign-up-form.tsx:38-39` call `router.invalidate()`,
  which re-runs the `beforeLoad` of `auth/login.tsx:56-61` that redirects an authenticated user
  (to `/todos` at the base, to `/` after issue 07). The app has no test runner (`package.json` has
  `check-types: tsc -b` and no `test`).
- v5 IA: `docs/design/v5/README.md:156-175` (sidebar: workspace switcher, Teams with team marks,
  footer with sync status).
- `<Toaster richColors />` is already mounted at `src/routes/__root.tsx:120`; the screens only call `toast`.
- Server functions: issue 08 contract table, issue 09 contract table.

## Scope

In scope: seven new route files (`onboarding`, `w/$slug`, `w/$slug/index`, `w/$slug/teams`,
`w/$slug/team/$teamKey/settings`, `w/$slug/settings/members`, `invite/$token`), a workspace hook, a
Convex error-to-message helper, a redirect-safety helper, and the sidebar filled from real data.

Out of scope: issues, board, drafts (issue 13); Appearance popover; mobile layout; inbox, pinned,
agents sections of the sidebar (shown only when they have data in later layers).

## Design

| Action | Path                                                           | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `src/lib/convex-errors.ts`                                     | `errorMessage(error: unknown): string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Create | `src/lib/redirect.ts`                                          | `safeRedirect(value: unknown): string \| undefined` (rule below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Create | `src/hooks/use-workspace.ts`                                   | `useWorkspaceBySlug(slug)` and `useTeamByKey(workspaceId, key)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Modify | `src/routes/index.tsx`                                         | Signed in (`context.isAuthenticated`): a child component runs `listMyWorkspaces` and renders `null` while `listMyWorkspaces` is pending, then `<Navigate>` to `/w/<first slug>` (first by name) or `/onboarding` when the list is empty                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify | `src/routes/auth/login.tsx`, `src/routes/auth/signup.tsx`      | Add `validateSearch: (search) => ({ redirect: safeRedirect(search.redirect) })`; in `beforeLoad` redirect an authenticated user to `search.redirect ?? "/"` with `redirect({ href })` (the default `/` is issue 07's edit; `/` then forwards to the workspace). `redirect({ href })` is valid for a relative path: in the installed `@tanstack/router-core@1.158.4`, `dist/esm/redirect.d.ts:12` types `href?: string` and `redirect.js:9-11` only infers `reloadDocument` when `new URL(href)` parses (an absolute URL). `auth/signup.tsx` passes `redirect={Route.useSearch().redirect}` to `SignUpForm` (`SignInForm` needs no prop: its `router.invalidate()` re-runs the route's `beforeLoad`) |
| Modify | `src/components/sign-up-form.tsx`                              | `SignUpForm` (`:21`, today without props) becomes `SignUpForm({ redirect }: { redirect?: string })` and passes `callbackURL: redirect` to `authClient.signUp.email` (`better-auth@1.7.29` `dist/api/routes/sign-up.d.mts:14`), so the logged verification link returns to the invite page                                                                                                                                                                                                                                                                                                                                                                                                           |
| Create | `src/routes/_authenticated/onboarding.tsx`                     | Create-workspace form                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Create | `src/routes/_authenticated/w/$slug.tsx`                        | Layout: `AppShell` + `WorkspaceSidebar`, `<Outlet />`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Create | `src/routes/_authenticated/w/$slug/index.tsx`                  | Workspace home: `PageHeader` with the workspace name, "Your teams" list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Create | `src/routes/_authenticated/w/$slug/teams.tsx`                  | All teams with Join / Request to join / Open                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create | `src/routes/_authenticated/w/$slug/team/$teamKey/settings.tsx` | Team name, key, members, pending requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Create | `src/routes/_authenticated/w/$slug/settings/members.tsx`       | Members, roles, suspend/remove, invitations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Create | `src/routes/invite/$token.tsx`                                 | Public preview; Accept when signed in, otherwise links to sign-up and back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Create | `src/components/workspace-sidebar.tsx`                         | Builds `RumikSidebar` (issue 04's barrel name for the v5 `Sidebar`) sections from `listTeams`; every sidebar item renders as a router link with `render={<Link … />}` (no `href`: issue 04 made it optional); the workspace switcher goes in `RumikSidebar`'s `header` slot (a web-ui `DropdownMenu` listing `listMyWorkspaces`, each item navigating to `/w/$slug`), and a team item links to `/w/$slug/team/$teamKey/settings` (issue 13 changes it to `.../issues`)                                                                                                                                                                                                                              |
| Modify | `src/routeTree.gen.ts`                                         | Regenerated by the overview's "App build without a deployment" command (`VITE_CONVEX_URL=https://placeholder.convex.cloud VITE_CONVEX_SITE_URL=https://placeholder.convex.site bun run --cwd apps/fullstack-fn-and-convex build`), not by the package filter build; commit the result                                                                                                                                                                                                                                                                                                                                                                                                               |
| Modify | `src/routes/_authenticated.tsx`                                | Render only `<Outlet />`; the shell moves to `w/$slug.tsx`; `onboarding` gets a centered card                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

Contract:

```ts
// src/lib/convex-errors.ts — maps ConvexError data.code to English copy; other errors -> "Something went wrong. Try again."
const MESSAGES: Record<ErrorCode, string> = {
  INTERNAL: "Something went wrong. Try again.",
  UNAUTHENTICATED: "Sign in with a verified email to continue.",
  MEMBER_REVOKED: "Your access to this workspace was removed.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "This item no longer exists.",
  CONFLICT: "That name or key is already taken.",
  ACCESS_LOST: "You lost access to this team.",
  VALIDATION: "Check the form and try again.",
  LAST_OWNER: "A workspace needs at least one active owner.",
  ALREADY_MEMBER: "Already a member.",
};
// Reads `error instanceof ConvexError ? error.data : null` (import { ConvexError } from "convex/values"),
// then `MESSAGES[data.code]` wins; `data.message` is used only when the code is not in `MESSAGES`. Anything else: "Something went wrong. Try again." (the `INTERNAL` copy).
export function errorMessage(error: unknown): string;

// src/hooks/use-workspace.ts — finds `slug` in `useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}))`;
// `data === undefined` (query pending) is "loading"; no match in the list is "missing"
export function useWorkspaceBySlug(slug: string):
  | { status: "loading" } | { status: "missing" }
  | { status: "ready"; workspaceId: string; role: "owner" | "admin" | "member" };
```

```ts
// also in src/lib/convex-errors.ts (ruling R5): the structured form of the same data, null for a non-ConvexError
export function errorData(error: unknown): { code: ErrorCode; message: string; opSeq?: number; reason?: string } | null;
// src/hooks/use-workspace.ts — finds `key` in `useQuery(convexQuery(api.teams.listTeams, { workspaceId }))`
export function useTeamByKey(workspaceId: string, key: string):
  | { status: "loading" } | { status: "missing" }
  | { status: "ready"; teamId: string; name: string; key: string; isMember: boolean; myRole: "lead" | "member" | null };
```

Every mutation in these screens uses `useMutation` from `convex/react` (not TanStack's), and reports failures with `toast.error(errorMessage(error))`. `errorMessage` is built on `errorData`; `errorData` returns `opSeq` only when `data.opSeq` is a
number (issue 13 shows it as "Change <opSeq>"), and `reason` only when `data.reason` is a string (issue 13 picks the publish copy from it). `ErrorCode` is `import type { ErrorCode } from
"@rumik/convex-api/convex/lib/errors"`. Unlike the `api` import (a `.d.ts` that `skipLibCheck`
skips), this is a `.ts` source, so `tsc -b` checks `errors.ts` under the app's stricter flags
(`verbatimModuleSyntax`, `noUnusedLocals`; `packages/config/tsconfig.web.json:13,19`); a type-only import is
erased, so no Convex server code reaches the bundle. If `check-types` reports errors inside
`errors.ts`, fall back to re-declaring the ten-code union in `convex-errors.ts` with a
`// mirrors convex/lib/errors.ts` comment and add a `packages/convex-api/tests/errorCodes.test.ts`
that reads that file as text and expects every `ERROR_CODES` entry in it. `MESSAGES` is typed
`Record<ErrorCode, string>`, so a code added later without copy fails `check-types`.

Screens (every write shows `errorMessage` in a `sonner` toast; English literals):

| Route                             | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Calls                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/onboarding`                     | Fields: Workspace name, URL slug (auto-derived from the name until the user edits the slug field, in this order: lowercase; replace each run of non-`[a-z0-9]` characters with `-`; cut to 32 characters; trim edge dashes), Issue prefix and Team key (text inputs that uppercase on every change, `maxLength` 5), Time zone (a text input whose default is `Intl.DateTimeFormat().resolvedOptions().timeZone`), Your name, First team name; button `Create workspace`; server `VALIDATION` and `CONFLICT` show as the toast                                                                                                                           | `createWorkspace`, then navigate to `/w/$slug`                                                                                                    |
| `/w/$slug` layout                 | Sidebar: workspace switcher in the `header` slot (from `listMyWorkspaces`), `Teams` section with one `SidebarItem` per team where `listTeams` returns `isMember: true` (issue 08's field; `TeamMark` + name), `All teams` link, footer `SyncStatus state="synced" label="Synced"`, Settings link for admins (link to `/w/$slug/settings/members`), and the account block moved from issue 04's `AuthenticatedLayout` (the user's email and the sign-out button calling `useSignOut()` from `src/hooks/use-session.ts:34`). A `MEMBER_REVOKED` error from the layout's `listTeams` or `getWorkspace` navigates to `/`, which re-reads `listMyWorkspaces` | `listMyWorkspaces`, `listTeams`, `getWorkspace`                                                                                                   |
| `/w/$slug` index                  | `PageHeader` title = workspace name; list of the member's teams                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `listTeams`                                                                                                                                       |
| `/w/$slug/teams`                  | Rows: `TeamMark`, name, key, then `Open` (member), `Request to join` (pending request shows `Requested` + `Cancel`), `Join` for admins (adds themselves)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `listTeams`, `listMyJoinRequests`, `requestToJoinTeam`, `cancelJoinRequest`, `addTeamMember`                                                      |
| `/w/$slug/team/$teamKey/settings` | Name and key form (lead/admin); members with role select and Remove; pending requests with Approve / Decline; Add member (select of `listMembers` rows with `status: "active"` that are not in the team; suspended members are excluded)                                                                                                                                                                                                                                                                                                                                                                                                                | `updateTeam`, `listTeamMembers`, `setTeamMemberRole`, `removeTeamMember`, `listTeamJoinRequests`, `decideJoinRequest`, `addTeamMember`            |
| `/w/$slug/settings/members`       | Members table (name, email, role, status) with role select (owner), Suspend / Reactivate / Remove (admin); Invitations: email, role, teams, `Create invite link` → shows the link `${location.origin}/invite/<token>` with Copy; pending list with Revoke                                                                                                                                                                                                                                                                                                                                                                                               | `listMembers`, `updateMemberRole`, `suspendMember`, `reactivateMember`, `removeMember`, `createInvitation`, `listInvitations`, `revokeInvitation` |
| `/invite/$token`                  | Workspace name, inviter (`invitedByName`), role, `emailHint`; `Accept invitation` when `useSession().session` is set, then `navigate({ to: "/w/$slug", params: { slug } })` with the `slug` that `acceptInvitation` returns; otherwise `Sign up` and `Sign in` links carrying `?redirect=/invite/<token>`; `null` preview shows "This invitation is no longer valid."; `expired: true` shows "This invitation has expired. Ask a workspace admin for a new link." with no Accept button                                                                                                                                                                 | `previewInvitation`, `acceptInvitation`                                                                                                           |

`$teamKey` resolves through `useTeamByKey` (`listTeams`, match on `key`), `$slug` through
`useWorkspaceBySlug` (`listMyWorkspaces`). The members page calls `listInvitations` only when the
workspace `role` is `owner` or `admin` (the query is admin-only and would toast `FORBIDDEN`).

`safeRedirect(value)` returns `value` only when it is a string that starts with `/`, whose second
character is neither `/` nor `\` (both would make a browser read it as another host), and that
contains no character with code below 0x20, no 0x7f and no `\` anywhere; `"/"` is accepted;
anything else gives `undefined`. `/auth/login` and `/auth/signup` read it through `validateSearch`.
The verification email link is printed in the Convex logs (issue 02); the sign-up form's
`callbackURL` carries the redirect through it, but this issue does not test that round trip.

| Edge case                                              | Expected behavior                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/w/unknown-slug`                                      | "Workspace not found" with a link to `/`                                                                                                                                                                                                                                                                                       |
| Member is suspended while on a page                    | Whichever signal arrives first (the live `listMyWorkspaces` dropping a workspace the layout already showed, or `MEMBER_REVOKED` from `listTeams`/`getWorkspace`), the layout navigates to `/`; "Workspace not found" is only for a slug never found during this mount. A write sent meanwhile toasts the `MEMBER_REVOKED` copy |
| `listTeams` or `getWorkspace` throws `MEMBER_REVOKED`  | The layout navigates to `/`, which re-reads `listMyWorkspaces`                                                                                                                                                                                                                                                                 |
| `redirect=https://evil.example`                        | Ignored; lands on `/`                                                                                                                                                                                                                                                                                                          |
| Non-admin opens `/w/$slug/settings/members`            | Read-only table, no actions, no invitations section                                                                                                                                                                                                                                                                            |
| `$teamKey` unknown in the workspace                    | "Team not found"                                                                                                                                                                                                                                                                                                               |
| `redirect=//evil.example` or `/\evil.example`          | Ignored; lands on `/`                                                                                                                                                                                                                                                                                                          |
| Signed-in user whose email differs from the invitation | `Accept invitation` fails with `FORBIDDEN` toast; the page stays                                                                                                                                                                                                                                                               |

## Acceptance criteria

- [ ] **AC1** (mechanical) `bun run check-types` passes and the seven new routes appear in the
      committed `src/routeTree.gen.ts`. The app has no test runner, so there is no unit test; the first
      red is this check after creating the route files that import `use-workspace.ts` and `errorMessage`
      before they exist.
- [ ] **AC2** (judgment) Outcome O14, layer 2: on a dev deployment, recorded with
      `cs-capture-evidence` as screenshots in the PR — (a) a new user completes `/onboarding` and lands
      on `/w/<slug>` with the first team in the sidebar; (b) the owner creates an invite link; a second
      user signs up with that email, opens the link, accepts, and sees the workspace; (c) the second
      user requests to join a second team and the owner approves it from team settings; the team
      appears in the second user's sidebar without a reload.
- [ ] **AC3** (judgment) `safeRedirect` follows the rule above (starts with `/`, second character not `/` or `\`, no control character, no `\`; `"/"` accepted), and both auth routes use it through `validateSearch`. From `apps/fullstack-fn-and-convex`: `bun -e 'import { safeRedirect as s } from "./src/lib/redirect"; const ok = s("/") === "/" && s("/w/a?x=1") === "/w/a?x=1" && [undefined, "https://evil.example", "//evil.example", "/\\evil.example", "/a\nb", "/a\\b", 5].every((v) => s(v) === undefined); if (!ok) process.exit(1)'` exits 0, and `grep -c "safeRedirect(" src/routes/auth/login.tsx src/routes/auth/signup.tsx` and `grep -c validateSearch src/routes/auth/login.tsx src/routes/auth/signup.tsx` each print at least 1 for both files.

## Verification

```sh
bun run build --filter='@rumik/*'
bun run check-types
bun run format
bun run verify
bun run dev  # then the AC2 scenario at http://localhost:3004
```

Before the change `/onboarding` and `/w/<slug>` render the router's not-found page.

## Stop and escalate if

- A screen needs a server function or field the contracts of issues 08–09 do not provide (name it;
  do not add server code in this issue).
- No dev deployment is reachable: AC2 is blocked (report it as such); AC1 and AC3 still run.
- `@convex-dev/react-query` does not deliver live updates for the sidebar after `addTeamMember`.

---
title: Operator waitlist
description: The optional niway-admin-kit component inside the product Convex deployment, its /api/admin-kit routes, and the operator panel that lives in another repository
lastVerified: 2027-01-02
paths:
  - packages/convex-api/admin-kit.json
  - packages/convex-api/convex/convex.config.ts
  - packages/convex-api/convex/http.ts
  - packages/convex-api/convex/lib/adminKitConfig.ts
  - packages/convex-api/convex/lib/adminKitRoutes.ts
  - scripts/env-sync-convex-prod.ts
---

# Operator waitlist

## What it does

A deployment with invite-only sign-up can keep its waitlist in the same Convex deployment as the
product. People join through a public form, an operator approves them in a panel, and the approval
adds the email to `signupAllowlist` in the same backend, with no second database or service to
keep in step.

It is off by default: with no `ADMIN_KIT_SECRET`, every `/api/admin-kit/*` route answers `404`. A
self-hosted deployment gets a component with empty tables and nothing else.

This repository holds only the backend. The panel, the public form, the proxy in front of them and
the text of any email belong to whoever runs the deployment.

## How it works

- `convex.config.ts` mounts the `niway-admin-kit-convex` component as `adminKit`. Its tables are
  isolated from the product's schema, and the Convex dashboard lists them under that component.
- `http.ts` calls `registerAdminKitRoutes`, which serves `GET` and `POST /api/admin-kit/*` from the
  `.convex.site` host. The web app Worker does not proxy them.
- **Public routes** (join, status) need no session. A join needs a Turnstile token and both are
  counted per visitor address in `rateLimits`.
- **Operator routes** need a valid Cloudflare Access assertion (`Cf-Access-Jwt-Assertion`) whose
  email is in `ADMIN_KIT_OPERATOR_EMAILS`: no valid assertion is `401`, another person is `403`.
  The assertion is verified here, because anyone can call `.convex.site` without passing through
  Access.
- **Approving** a person writes `signupAllowlist` (batch `waitlist`, with the operator), then calls
  the optional approval webhook and records `approvalNotifiedAt`. If a step fails, the entry stays
  approved with a failed hook, and the panel's retry runs it again. A retry never restores access
  that was revoked after the approval, in the panel or through `/ops/v1/allowlist.revoke`.
- **Revoke access** records `accessRevokedAt` and removes the email from `signupAllowlist`. To let
  that person in again, call `POST /ops/v1/allowlist.approve`.

## Contracts

- **The proxy** forwards `/api/admin-kit/*` to `https://<deployment>.convex.site` with the Access
  assertion untouched. To have limits per visitor it also sends `x-admin-kit-client-ip` with
  `Authorization: Bearer <OPS_API_SECRET>`; without that bearer the header is ignored.
- **The proxy refuses cross-site writes.** It turns the Access cookie into an assertion, so it must
  check `Origin` or `Sec-Fetch-Site` on every `POST` to an operator route.
- **The approval webhook** is a `POST` to `ADMIN_KIT_APPROVAL_WEBHOOK_URL` (https) with
  `Authorization: Bearer <ADMIN_KIT_APPROVAL_WEBHOOK_SECRET>`, an `idempotency-key` header and
  `{ "type": "waitlist.approved", "id", "entryId", "email" }`. Any answer outside 2xx, a redirect
  or 10 seconds without an answer counts as a failure. A retry can repeat a call that did arrive,
  so the receiver must deduplicate by `entryId` or by the key.
- **Fields:** `teamSize`, `currentTools` and `useCase` come from the form. `approvalNotifiedAt` and
  `accessRevokedAt` are written only by the server; a join that sends them is `400`.
- The variables are listed in [env-config](env-config.md).

## Decisions

- **The waitlist is a component of the product's Convex deployment, not a separate service:** an
  approval and the sign-up gate then share one backend, and the operator sees both in one
  dashboard. The component has to be registered here because each `convex deploy` replaces every
  function of the deployment, so no second repository can add to it. _Rejected:_ a second Convex
  project or an external database, which needs a copy of each approval over HTTP and can disagree
  with the gate. _Reopen when:_ waitlist traffic uses a visible share of the product deployment's
  limits, or one waitlist has to serve more than one product.
- **The component stores leads, but the product's tables do not:** form answers stay in the
  component's isolated tables, product functions never read them, and `signupAllowlist` still holds
  only an email and its approval. Panel, form and email text stay out of this repository.
  _Rejected:_ waitlist columns on `signupAllowlist`. _Reopen when:_ the product needs a form answer
  after sign-up.
- **`components.adminKit.store.read` and `write` are called only through the kit's HTTP handler:**
  those two functions check no caller, so a public query or mutation that reaches them would give
  every lead to anyone. _Reopen when:_ the component checks its caller itself.
- **The handler is built per request, with `createConvexHttpHandler`, instead of
  `mountConvexHttpRoutes`:** the kit's hooks and rate limiter receive no Convex context, and both
  need `runMutation`. It runs the same route and admin checks. _Rejected:_ HTTP calls from a hook
  back to this deployment. _Reopen when:_ the kit passes the host's context to hooks and limits.
- **Operators are people verified by Cloudflare Access, not product accounts:** a product session
  never opens the panel, so a stolen or wrongly promoted Rumik account exposes no lead. _Rejected:_
  an admin role in Better Auth; the operator API bearer alone, which names a service and not a
  person. _Reopen when:_ a deployment without Cloudflare needs the panel.
- **A missing setting closes its part:** no secret means `404`, no Access settings means no
  operator, no Turnstile secret means no joins. _Rejected:_ a join without a captcha when the
  secret is missing. _Reopen when:_ a deployment needs another captcha provider.

## Gotchas

- `npx convex dev` writes `AGENTS.md` and `CLAUDE.md` in `packages/convex-api` on some runs. Do not
  commit them.
- `admin-kit doctor --url https://<deployment>.convex.site` (run in `packages/convex-api`) checks
  that the operator endpoint answers `401` only for the add-ons listed in `admin-kit.json`.
- An operator's approval through real Cloudflare Access has not been exercised yet; tests cover it
  with assertions signed by a local key.

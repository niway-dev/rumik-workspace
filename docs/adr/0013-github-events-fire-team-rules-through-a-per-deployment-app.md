# ADR-0013: GitHub Events Fire Team Rules Through a Per-Deployment App

- **Status:** proposed (2026-12-09). Not implemented. Unlike the four ADRs written with it (scope, issue keys, document truth, membership), this decision has not had an adversarial review.
- **Decides:** How Rumik connects to GitHub, what a GitHub pull request or issue does to a Rumik issue, and who decides that.

## Context

The owner wants issues related to GitHub and asked that closing on one side closes the other "or
whatever the user wants", with the integration properly architected.

Three facts shape the answer:

- [The architecture](../architecture.md) forbids mandatory calls to a Niway service: the core runs
  on self-hosted or customer-owned Convex. A GitHub App has one webhook URL, and every deployment
  has a different one.
- GitHub does not retry a failed webhook delivery; failed ones are redelivered through its API
  ([GitHub's page on failed deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)).
  Its best-practices page asks for an answer within ten seconds, signature verification, and use of
  the delivery id, and promises no ordering
  ([best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)).
- Linear links pull requests by key and lets each team map pull request events to statuses, per
  target branch, and separately offers a field-level issue sync limited to one two-way repository
  per team ([Linear's GitHub page](https://linear.app/docs/github)). Self-hosted Plane registers
  one GitHub App per instance ([Plane's guide](https://developers.plane.so/self-hosting/govern/integrations/github)).

## Decision

1. **One GitHub App per deployment.** Setup creates it through GitHub's manifest flow and keeps its
   credentials as deployment environment values. Its webhook is the deployment's own HTTP endpoint.
   A workspace owner installs it; team leads link repositories to their teams.
2. **Links, not copies.** A pull request or a GitHub issue attaches to a Rumik issue as an
   `externalLinks` row holding its identity and current state. Title, description, comments, labels
   and assignees are not synced. "Create from GitHub issue" copies title and body once.
3. **Rules are data.** `automationRules` belong to a team: a trigger, optional conditions
   (repository, target branch) and one action (set a status, close or reopen the GitHub issue, post
   a comment, or nothing). Each team starts with defaults and changes them.
4. **An inbox, then state.** The endpoint verifies the signature, stores the event under its
   delivery id and answers. Processing updates the link only if the event is newer, then evaluates
   rules against the current state of all the issue's links. The outcome does not depend on
   delivery order.
5. **Server only, live only.** Rules run on the server when a live operation or an inbound event
   changes state. A draft fires nothing until published.
6. **The integration is its own actor.** It writes live operations marked with the rule that caused
   them and, when known, the member on whose behalf. It is not an agent and does not draft: a
   person with rights configured the rule and the rule is deterministic.
7. **Trust and reach.** A link is created only when the repository is linked to the issue's team.
   A pull request from a fork by an author with no linked member fires nothing until merged.
8. **No loops, no silent loss.** An operation caused by GitHub never fires a rule that calls GitHub
   for the same link. Outbound calls go through an outbox with idempotency keys. A scheduled job
   redelivers failed deliveries and refreshes open links.
9. **Forward only.** A status rule moves an issue forward by category; only reopen triggers move it
   back.

## Alternatives Rejected

- **Field-level two-way sync of issues.** It is what Linear's Issues Sync offers. Rejected for now
  because every synced field needs conflict rules, comment identity mapping and Markdown dialect
  conversion, and each is a path for update loops. Linking plus status rules covers the request.
- **A central relay operated by Niway that forwards webhooks to deployments.** One app for
  everyone and no setup. Rejected because it is a mandatory central service.
- **Hard-coded behavior (merged means done).** Less to build. Rejected because the owner asked for
  the outcome to be the user's choice, and teams with staging branches need different outcomes.
- **Applying each webhook as a change in arrival order.** The obvious implementation. Rejected
  because deliveries can arrive out of order or not at all.
- **Routing integration changes through private changesets.** Consistent with agents, but nobody
  would be there to publish a merge.

## Consequences

- Self-hosters do a one-time app registration; the managed deployment's operator does it once for
  all its workspaces.
- A person outside the workspace can move an issue by merging a linked pull request. That is the
  feature; the rule and the repository link are the authorization, and both are recorded on the
  operation.
- `externalLinks` and `automationRules` name no provider in their shape, so another provider is a
  new adapter and new triggers.
- The inbox and outbox are tables that never sync to clients and need retention.
- A team that wants GitHub and Rumik descriptions to match will not get it from this design.

## Non-goals

- Syncing fields other than state.
- GitLab, Bitbucket and other providers.
- Showing checks, reviews or diffs inside Rumik.
- Creating branches or pull requests from Rumik.

## Reopen Condition

Reopen the field-sync question when a team runs its public issue tracker on GitHub and its planning
in Rumik and must keep titles, descriptions and comments identical. Reopen the per-deployment app
if GitHub offers a way for one app to deliver to many endpoints.

# Agent handoff

Read `README.md`, `docs/architecture.md` and the eleven context documents (`docs/01`–`docs/11`)
before proposing an implementation. `CLAUDE.md` holds the codebase rules inherited from the
template; both files apply.

- Separate the owner's direction, hypotheses and pending decisions. Do not invent requirements, and
  do not treat historical figures as current.
- First produce ADRs, a validation plan and a small backlog with acceptance criteria.
- Validate Convex, auth, permissions, sync, licensing and costs before committing to an
  architecture. Do not build everything at once.
- Keep the core independent of Niway, the SDK shared, and the server as the authority.
- Do not trade security or integrity for UX or cost.
- Update the decision log (`docs/11-decisions-and-open-questions.md`, `docs/adr/`) when the owner
  approves a change; record evidence from tests and benchmarks.
- Do not deploy or contract external services without authorization.

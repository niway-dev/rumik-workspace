# Agent handoff

Read `README.md`, `docs/architecture.md`, the approved design `docs/specs/2026-12-09-scoped-data-model-design.md`, the feature docs in `docs/features/` and the eleven context documents (`docs/01`–`docs/11`)
before proposing an implementation. `CLAUDE.md` holds the codebase rules inherited from the
template; both files apply.

- Separate the owner's direction, hypotheses and pending decisions. Do not invent requirements, and
  do not treat historical figures as current.
- First produce a spec in `docs/specs/`, a validation plan and a small backlog with acceptance criteria.
- Validate Convex, auth, permissions, sync and costs before committing to an
  architecture. Do not build everything at once.
- Keep the core independent of Niway, the SDK shared, and the server as the authority.
- Do not trade security or integrity for UX or cost.
- When the owner approves a change, record the decision in place in the owning
  `docs/features/<slug>.md` (`## Decisions`), or in `docs/architecture.md` when it spans 3 or more
  features; never create ADR files. Record evidence from tests and benchmarks.
- Do not deploy or contract external services without authorization.

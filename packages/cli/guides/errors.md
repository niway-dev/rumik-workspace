# rumik guide errors

Exit codes: 0 ok, 1 error, 2 bad input, 3 authentication or permission, 4 conflict. `import linear`
also exits 1 when a real run lost something (`rumik guide import`).

With `--json` a failure is one object on stdout:
`{"error": {"code", "message", "hint", "next", "guide"}}`, plus `field`, `reason`, `options`,
`candidates`, `line` or `construct` when they apply. `next` is a command to run, when there is one;
`guide` is the topic that explains the case (`rumik guide <topic>`). Without `--json` the same lines
go to stderr.

- Exit 2: read `options` for the valid names, or `line` for the Markdown that was refused.
- Exit 3: not a retry. For `FORBIDDEN` run `rumik capabilities`; a missing scope needs a person to
  mint another key. For `UNAUTHENTICATED` or `MEMBER_REVOKED` run `rumik doctor`: the key does not
  work, so `capabilities` would fail the same way.
- Exit 4: someone else changed it. Read it again, merge, retry. Never add `--force` unasked.
- `RATE_LIMITED`: a key writes 60 times a minute. Wait, then retry.
- `NETWORK`: run `rumik doctor`.

Writes carry an operation id, so running the same command again does not write twice (`rumik
workflow apply` is safe to repeat too).

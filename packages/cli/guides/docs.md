# rumik guide docs

A document belongs to a team, never to a project.

## One document, online

```bash
rumik docs list --team CORE --limit 20
rumik docs list --all
rumik docs list --cursor <nextCursor>
rumik docs get DOC-3 --md
rumik docs create --team CORE --title "Login design" --file design.md --tags auth,spec --spec-for CORE-11
rumik docs update DOC-3 --file design.md --title "Login" --tags auth --base-rev 2
rumik docs publish DOC-3 --team CORE
```

`--spec-for` makes the new document the issue's spec, the one to read first; write `[[CORE-11]]` in
it to link back. `publish` moves your private draft into a team.

## Many documents, like Git

```bash
rumik docs checkout ./docs --team CORE
rumik docs checkout ./docs --doc DOC-3
rumik docs status ./docs
rumik docs push ./docs --dry-run
rumik docs push ./docs --team CORE --on-conflict draft
rumik docs push ./docs --draft
```

- Edit only the `.md` files; leave `.rumik-checkout.json` and `.rumik-base/` alone.
- A new `.md` file becomes a new document, in the checkout's team or the one `--team` names.
- Exit 4 is a conflict: nothing was overwritten. Read `.rumik-conflicts/<KEY>/`, merge, push again.
  `--on-conflict draft` sends it as a proposal a member resolves; `--on-conflict report` is the default.
- `--draft` proposes every body change instead of writing it. A document in publish mode only takes
  proposals.
- Never edit the desktop app's `.md` mirror folder.

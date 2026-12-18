# rumik-mcp

Official Model Context Protocol (MCP) server (`rumik-mcp`) for [Rumik](https://github.com/niway-dev/rumik-workspace) — ten Markdown-first, task-shaped tools for issues, comments, leases, and docs over `stdio`.

Use `rumik-mcp` in MCP hosts without a shell (Claude Desktop, Cursor, Claude Code, and other MCP clients). If your agent has a shell and edits local `.md` files directly, see [`rumik-cli`](https://www.npmjs.com/package/rumik-cli).

## Setup

Requires Node.js `>= 20`. Create an agent key (`rmk_...`) in Rumik under **Settings → Agents → Mint key**.

### Claude Code

```bash
claude mcp add rumik \
  --env RUMIK_URL=https://your-rumik-site.convex.site \
  --env RUMIK_API_KEY=rmk_... \
  -- npx -y rumik-mcp
```

### Other MCP clients (`mcp.json`)

```json
{
  "mcpServers": {
    "rumik": {
      "command": "npx",
      "args": ["-y", "rumik-mcp"],
      "env": {
        "RUMIK_URL": "https://your-rumik-site.convex.site",
        "RUMIK_API_KEY": "rmk_..."
      }
    }
  }
}
```

`rumik-mcp` reads `RUMIK_URL` and `RUMIK_API_KEY` from the environment and writes nothing to disk.

## Tools

Everything sent and returned uses Markdown and readable keys (`CORE-11`, `DOC-3`, team/status/label names) — never ProseMirror JSON or internal UUIDs.

| Tool                   | Purpose                                                                                                            | Required scope              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| `rumik_context`        | Key identity, scopes, and each readable team's statuses, labels, and projects                                      | `read`                      |
| `rumik_issues_list`    | List issues by team and status category with cursor pagination                                                     | `read`                      |
| `rumik_issue_get`      | Read one issue as Markdown with comments, lease, and description revision                                          | `read`                      |
| `rumik_issue_write`    | Create or update an issue; link a spec doc with `specDocKey`                                                       | `drafts:write` or `publish` |
| `rumik_issue_start`    | Claim a lease, move the issue to started, and return branch name + lease token                                     | `lease`                     |
| `rumik_issue_activity` | Read what changed on an issue since a revision                                                                     | `read`                      |
| `rumik_comment_add`    | Add a Markdown comment to an issue                                                                                 | `drafts:write` or `publish` |
| `rumik_doc_get`        | Read a document as Markdown with its body revision                                                                 | `read`                      |
| `rumik_doc_write`      | Create, update, or publish a document; supports conflict-safe proposals (`onConflict: "propose"`, `propose: true`) | `drafts:write` or `publish` |
| `rumik_lease`          | Renew or release a lease held by the key                                                                           | `lease`                     |

## Safety guarantees

- **Revision-checked writes:** description and document body edits require the revision from the preceding read (`descriptionBaseRev` / `baseBodyRev`), preventing silent overwrites.
- **Proposal mode for doc conflicts:** `rumik_doc_write` with `onConflict: "propose"` or `propose: true` sends changes through Rumik's draft changeset flow so a human reviews them in the three-way merge UI.
- **Self-correcting tool errors:** unknown names return valid options, stale writes return the current revision, and unsupported Markdown returns the exact line number.

## License

MIT — [niway-dev/rumik-workspace](https://github.com/niway-dev/rumik-workspace)

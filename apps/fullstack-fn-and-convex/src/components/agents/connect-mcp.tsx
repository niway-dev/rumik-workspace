import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Muted } from "@/components/page";
import { CommandBox, KEY_PLACEHOLDER } from "./connect-cli";

const styles = stylex.create({
  details: { color: v5.ink, fontSize: "13px", marginTop: "20px" },
  summary: { cursor: "pointer", fontWeight: 500 },
  body: { display: "flex", flexDirection: "column", gap: "10px", marginTop: "10px" },
  label: { color: v5.ink, fontSize: "12px", fontWeight: 500, margin: 0 },
});

/** The command that registers the MCP server with Claude Code. */
export function connectMcpCommand({
  siteUrl,
  apiKey = KEY_PLACEHOLDER,
}: {
  siteUrl: string;
  apiKey?: string;
}): string {
  return [
    "claude mcp add rumik \\",
    `  --env RUMIK_URL=${siteUrl} \\`,
    `  --env RUMIK_API_KEY=${apiKey} \\`,
    "  -- npx -y @rumik/mcp",
  ].join("\n");
}

/** The `mcpServers` entry for any other MCP client (Cursor, Windsurf, Claude Desktop, ...). */
export function connectMcpJson({
  siteUrl,
  apiKey = KEY_PLACEHOLDER,
}: {
  siteUrl: string;
  apiKey?: string;
}): string {
  return JSON.stringify(
    {
      mcpServers: {
        rumik: {
          command: "npx",
          args: ["-y", "@rumik/mcp"],
          env: { RUMIK_URL: siteUrl, RUMIK_API_KEY: apiKey },
        },
      },
    },
    null,
    2,
  );
}

/** Both MCP setups, copy-ready. `apiKey` is only ever a key just minted; otherwise `rmk_...`. */
export function ConnectMcpBlock({ siteUrl, apiKey }: { siteUrl: string; apiKey?: string }) {
  const input = { siteUrl, ...(apiKey === undefined ? {} : { apiKey }) };
  return (
    <>
      <p {...stylex.props(styles.label)}>Claude Code</p>
      <CommandBox
        text={connectMcpCommand(input)}
        ariaLabel="MCP setup command"
        label="Copy command"
      />
      <p {...stylex.props(styles.label)}>Other MCP clients (mcp.json)</p>
      <CommandBox text={connectMcpJson(input)} ariaLabel="MCP config" label="Copy config" />
    </>
  );
}

/**
 * Beside the CLI block on Settings → Agents, closed by default and holding a placeholder instead
 * of a key (a key is shown once, in the mint dialog).
 */
export function ConnectMcpSection({ siteUrl }: { siteUrl: string }) {
  return (
    <details {...stylex.props(styles.details)}>
      <summary {...stylex.props(styles.summary)}>Connect an MCP client</summary>
      <div {...stylex.props(styles.body)}>
        <Muted>
          The MCP server gives an agent the same issues, documents and leases as ten tools, with
          everything in Markdown. It runs on the agent's machine and reads the URL and key from its
          environment. Mint a key above, then register it.
        </Muted>
        <ConnectMcpBlock siteUrl={siteUrl} />
      </div>
    </details>
  );
}

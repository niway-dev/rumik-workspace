import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { CommandBox, connectMcpCommand, connectMcpJson } from "@rumik/web-ui";

import { Muted } from "@/components/page";

const styles = stylex.create({
  details: { color: v5.ink, fontSize: typeScale.ui, marginTop: "20px" },
  summary: { cursor: "pointer", fontWeight: 500 },
  body: { display: "flex", flexDirection: "column", gap: "10px", marginTop: "10px" },
  label: { color: v5.ink, fontSize: typeScale.small, fontWeight: 500, margin: 0 },
});

export { connectMcpCommand, connectMcpJson };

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

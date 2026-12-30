import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { loginCommand } from "./login-command";

import { Button } from "../../ui/button";

/** What the install block shows where a key is not at hand: a placeholder, never a real secret. */
export const KEY_PLACEHOLDER = "rmk_...";

const styles = stylex.create({
  box: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  code: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    lineHeight: 1.6,
    margin: 0,
    maxWidth: "100%",
    overflowX: "auto",
    padding: "10px 12px",
    whiteSpace: "pre",
  },
  actions: { alignItems: "center", display: "flex", flexShrink: 0, gap: "6px" },
});

/** The snippet's own comments: the lines a person reads, not the ones they run. */
export type CliComments = { install: string; connect: string; noDisk: string; skill: string };

export const CLI_COMMENTS: CliComments = {
  install: "1. Install the CLI",
  connect: "2. Connect it (stored in ~/.config/rumik/config.json, mode 0600)",
  noDisk: "or, to write nothing to disk (CI, agent shells):",
  skill: "3. Teach your coding agent the CLI, then check the setup",
};

/**
 * The commands that take a person from nothing to an agent that knows Rumik, in order: install the
 * CLI, connect it, install the skill, check. `apiKey` is only ever the key a person has just minted
 * (the mint dialog), never a stored one: everywhere else the block carries `rmk_...`.
 */
export function connectCliCommands({
  siteUrl,
  apiKey = KEY_PLACEHOLDER,
  comments = CLI_COMMENTS,
}: {
  siteUrl: string;
  apiKey?: string;
  comments?: CliComments;
}): string {
  return [
    `# ${comments.install}`,
    "bun add -g rumik-cli",
    "",
    `# ${comments.connect}`,
    loginCommand(siteUrl, apiKey),
    `# ${comments.noDisk}`,
    `# export RUMIK_URL=${siteUrl} RUMIK_API_KEY=${apiKey}`,
    "",
    `# ${comments.skill}`,
    "rumik skill install",
    "rumik doctor",
  ].join("\n");
}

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
    "  -- npx -y rumik-mcp",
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
          args: ["-y", "rumik-mcp"],
          env: { RUMIK_URL: siteUrl, RUMIK_API_KEY: apiKey },
        },
      },
    },
    null,
    2,
  );
}

/** A code box with a Copy button: the shape every setup block on Settings → Agents shares. */
export function CommandBox({
  text,
  ariaLabel,
  label = "Copy commands",
  copiedLabel = "Copied",
}: {
  text: string;
  ariaLabel: string;
  label?: string;
  copiedLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div {...stylex.props(styles.box)}>
      <pre aria-label={ariaLabel} {...stylex.props(styles.code)}>
        {text}
      </pre>
      <div {...stylex.props(styles.actions)}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
        >
          {copied ? copiedLabel : label}
        </Button>
      </div>
    </div>
  );
}

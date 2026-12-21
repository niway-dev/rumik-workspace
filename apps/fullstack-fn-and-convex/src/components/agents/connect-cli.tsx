import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "@rumik/web-ui";

import { Actions, Muted } from "@/components/page";

/** What the install block shows where a key is not at hand: a placeholder, never a real secret. */
export const KEY_PLACEHOLDER = "rmk_...";

const styles = stylex.create({
  box: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  code: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    lineHeight: 1.6,
    margin: 0,
    maxWidth: "100%",
    overflowX: "auto",
    padding: "10px 12px",
    whiteSpace: "pre",
  },
  details: { color: v5.ink, fontSize: "13px", marginTop: "20px" },
  summary: { cursor: "pointer", fontWeight: 500 },
  body: { display: "flex", flexDirection: "column", gap: "8px", marginTop: "10px" },
});

/**
 * The commands that take a person from nothing to an agent that knows Rumik, in order: install the
 * CLI, connect it, install the skill, check. `apiKey` is only ever the key a person has just minted
 * (the mint dialog), never a stored one: everywhere else the block carries `rmk_...`.
 */
export function connectCliCommands({
  siteUrl,
  apiKey = KEY_PLACEHOLDER,
}: {
  siteUrl: string;
  apiKey?: string;
}): string {
  return [
    "# 1. Install the CLI",
    "bun add -g rumik-cli",
    "",
    "# 2. Connect it (stored in ~/.config/rumik/config.json, mode 0600)",
    `rumik auth login --url ${siteUrl} --key ${apiKey}`,
    "# or, to write nothing to disk (CI, agent shells):",
    `# export RUMIK_URL=${siteUrl} RUMIK_API_KEY=${apiKey}`,
    "",
    "# 3. Teach your coding agent the CLI, then check the setup",
    "rumik skill install",
    "rumik doctor",
  ].join("\n");
}

/** A code box with a Copy button: the shape every setup block on Settings → Agents shares. */
export function CommandBox({
  text,
  ariaLabel,
  label = "Copy commands",
}: {
  text: string;
  ariaLabel: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div {...stylex.props(styles.box)}>
      <pre aria-label={ariaLabel} {...stylex.props(styles.code)}>
        {text}
      </pre>
      <Actions>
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
          {copied ? "Copied" : label}
        </Button>
      </Actions>
    </div>
  );
}

/** The copy-ready block: the commands in a code box, with a Copy button. */
export function ConnectCliBlock({
  siteUrl,
  apiKey,
  label = "Copy commands",
}: {
  siteUrl: string;
  apiKey?: string;
  label?: string;
}) {
  const text = connectCliCommands({ siteUrl, ...(apiKey === undefined ? {} : { apiKey }) });
  return <CommandBox text={text} ariaLabel="CLI setup commands" label={label} />;
}

/**
 * Always reachable on Settings → Agents, closed by default. It holds a placeholder instead of a key:
 * a key is shown once, in the mint dialog, and never again.
 */
export function ConnectCliSection({ siteUrl }: { siteUrl: string }) {
  return (
    <details {...stylex.props(styles.details)}>
      <summary {...stylex.props(styles.summary)}>Connect the Rumik CLI</summary>
      <div {...stylex.props(styles.body)}>
        <Muted>
          The CLI lets a coding agent read issues, claim and update them, and edit documents with
          full context. Mint a key above, then run these commands where the agent works.
        </Muted>
        <ConnectCliBlock siteUrl={siteUrl} />
      </div>
    </details>
  );
}

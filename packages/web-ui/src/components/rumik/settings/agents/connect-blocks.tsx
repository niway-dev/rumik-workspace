/**
 * How to connect the CLI and an MCP client. `apiKey` is only ever a key just minted (the mint
 * dialog); everywhere else the blocks carry `rmk_...`, since a key is shown once.
 */
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import {
  CommandBox,
  connectCliCommands,
  connectMcpCommand,
  connectMcpJson,
} from "../../onboarding/commands";
import type { ConnectCopy } from "./agents-copy";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    minWidth: 0,
  },
  section: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: { ":first-child": 0, default: "1px" },
    fontSize: typeScale.ui,
    minWidth: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
  summary: { cursor: "pointer", fontWeight: 500 },
  body: { display: "flex", flexDirection: "column", gap: "10px", marginTop: "10px", minWidth: 0 },
  text: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  label: { color: v5.ink, fontSize: typeScale.small, fontWeight: 500, margin: 0 },
});

type BlockProps = { siteUrl: string; apiKey?: string; copy: ConnectCopy };

export function ConnectCliBlock({ siteUrl, apiKey, copy }: BlockProps) {
  return (
    <CommandBox
      text={connectCliCommands({
        siteUrl,
        comments: copy.cliComments,
        ...(apiKey === undefined ? {} : { apiKey }),
      })}
      ariaLabel={copy.cliBlockLabel}
      label={copy.copyCommands}
      copiedLabel={copy.copied}
    />
  );
}

export function ConnectMcpBlock({ siteUrl, apiKey, copy }: BlockProps) {
  const input = { siteUrl, ...(apiKey === undefined ? {} : { apiKey }) };
  return (
    <>
      <p {...stylex.props(styles.label)}>{copy.claudeCode}</p>
      <CommandBox
        text={connectMcpCommand(input)}
        ariaLabel={copy.mcpCommandLabel}
        label={copy.copyCommand}
        copiedLabel={copy.copied}
      />
      <p {...stylex.props(styles.label)}>{copy.otherClients}</p>
      <CommandBox
        text={connectMcpJson(input)}
        ariaLabel={copy.mcpConfigLabel}
        label={copy.copyConfig}
        copiedLabel={copy.copied}
      />
    </>
  );
}

/** Both setups under the agents, closed by default and holding a placeholder instead of a key. */
export function ConnectSections({ siteUrl, copy }: { siteUrl: string; copy: ConnectCopy }) {
  return (
    <div {...stylex.props(styles.card)}>
      <details {...stylex.props(styles.section)}>
        <summary {...stylex.props(styles.summary)}>{copy.cliTitle}</summary>
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.text)}>{copy.cliBody}</p>
          <ConnectCliBlock siteUrl={siteUrl} copy={copy} />
        </div>
      </details>
      <details {...stylex.props(styles.section)}>
        <summary {...stylex.props(styles.summary)}>{copy.mcpTitle}</summary>
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.text)}>{copy.mcpBody}</p>
          <ConnectMcpBlock siteUrl={siteUrl} copy={copy} />
        </div>
      </details>
    </div>
  );
}

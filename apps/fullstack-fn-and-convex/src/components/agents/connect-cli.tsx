import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { CommandBox, connectCliCommands, KEY_PLACEHOLDER } from "@rumik/web-ui";

import { Muted } from "@/components/page";

const styles = stylex.create({
  details: { color: v5.ink, fontSize: typeScale.ui, marginTop: "20px" },
  summary: { cursor: "pointer", fontWeight: 500 },
  body: { display: "flex", flexDirection: "column", gap: "8px", marginTop: "10px" },
});

export { CommandBox, connectCliCommands, KEY_PLACEHOLDER };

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

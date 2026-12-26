import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";

const styles = stylex.create({
  footer: {
    backgroundColor: v5.bg,
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    flex: "0 0 auto",
    paddingBlockEnd: "max(8px, env(safe-area-inset-bottom))",
    paddingBlockStart: "8px",
    paddingInline: { default: "14px", "@media (max-width: 560px)": "10px" },
    width: "100%",
  },
  bar: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 10px",
    paddingBlock: "7px",
    paddingInline: "12px 8px",
  },
  text: { color: v5.ink, flex: "1 1 180px", fontSize: typeScale.label, margin: 0, minWidth: 0 },
});

export type SessionEndedBarProps = {
  /** Changes on this device that the server does not have yet. */
  pending: number;
  /** The sign-in page. A full page load: a new session starts every client of the tab again. */
  signInHref: string;
};

/** The session is over and only the member can fix it: what waits, and the way back in. */
export function SessionEndedBar({ pending, signInHref }: SessionEndedBarProps) {
  const goal =
    pending > 0 ? `sync ${pending} ${pending === 1 ? "change" : "changes"}` : "keep syncing";
  return (
    <div {...stylex.props(styles.footer)}>
      <div {...stylex.props(styles.bar)}>
        <p role="status" {...stylex.props(styles.text)}>
          {`Your session ended. Sign in to ${goal}.`}
        </p>
        <Button size="sm" render={<a href={signInHref} />}>
          Sign in
        </Button>
      </div>
    </div>
  );
}

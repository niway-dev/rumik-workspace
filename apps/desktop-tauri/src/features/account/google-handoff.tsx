import * as stylex from "@stylexjs/stylex";
import { useState, type FormEvent } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, Input } from "@rumik/web-ui";

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "8px" },
  hint: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  fail: { color: v5.danger, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  muted: { color: v5.ink3, fontSize: typeScale.small, lineHeight: 1.5, margin: 0 },
  row: { alignItems: "stretch", display: "flex", gap: "8px" },
  code: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    flexGrow: 1,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    lineHeight: 1.4,
    minWidth: 0,
    overflowWrap: "anywhere",
    paddingBlock: "8px",
    paddingInline: "10px",
  },
  // The 38 px height of the pre-session fields and the buttons beside them.
  input: {
    flexGrow: 1,
    fontFamily: v5.fontMono,
    fontSize: { "@media (pointer: coarse)": "16px", default: typeScale.small },
    height: "38px",
  },
  button: { height: "38px" },
  form: { display: "flex", flexDirection: "column", gap: "8px" },
  label: {
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    fontSize: typeScale.small,
  },
});

/**
 * The RFC 8252 Google sign-in pending notice: finish in the browser, copy the sign-in link for
 * another browser profile, or paste the `rumik://auth/callback` link the browser page shows when
 * the app cannot be opened by the OS. Shared by the Sign-in and Invite screens.
 */
export function GoogleHandoffNotice({
  authUrl,
  busy,
  onFinishFromLink,
}: {
  authUrl: string | null;
  busy: boolean;
  onFinishFromLink: (raw: string) => Promise<void> | void;
}) {
  const [returnLink, setReturnLink] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);

  const copyLink = async (url: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailed(false);
    } catch (error) {
      console.warn("[account] could not copy the sign-in link", error);
      setCopyFailed(true);
    }
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (returnLink.trim() === "") return;
    try {
      await onFinishFromLink(returnLink);
      setReturnLink("");
    } catch (error) {
      console.warn("[account] could not finish the browser sign-in from the pasted link", error);
    }
  };

  return (
    <div {...stylex.props(styles.stack)}>
      <p role="status" {...stylex.props(styles.hint)}>
        Finish signing in in your browser, then come back to Rumik.
      </p>
      {authUrl === null ? null : (
        <>
          <p {...stylex.props(styles.hint)}>
            Wrong browser profile? Paste this link into the right one.
          </p>
          <div {...stylex.props(styles.row)}>
            <code {...stylex.props(styles.code)}>{authUrl}</code>
            <Button
              type="button"
              variant="outline"
              aria-label="Copy sign-in link"
              style={styles.button}
              onClick={() => void copyLink(authUrl)}
            >
              {copyFailed ? "Copy failed" : "Copy"}
            </Button>
          </div>
          {copyFailed ? (
            <p role="alert" {...stylex.props(styles.fail)}>
              Could not copy the link. Select it and copy it manually.
            </p>
          ) : null}
        </>
      )}
      <form
        aria-label="Finish with a pasted link"
        onSubmit={(event) => void submit(event)}
        {...stylex.props(styles.form)}
      >
        <label {...stylex.props(styles.label)}>
          Rumik did not open? Paste the link the browser page shows:
          <div {...stylex.props(styles.row)}>
            <Input
              type="text"
              placeholder="rumik://auth/callback?…"
              autoComplete="off"
              spellCheck={false}
              value={returnLink}
              onChange={(event) => setReturnLink(event.target.value)}
              style={styles.input}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={busy || returnLink.trim() === ""}
              style={styles.button}
            >
              Finish sign-in
            </Button>
          </div>
        </label>
      </form>
    </div>
  );
}

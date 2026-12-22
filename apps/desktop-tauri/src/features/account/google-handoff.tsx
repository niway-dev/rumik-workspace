import * as stylex from "@stylexjs/stylex";
import { useState, type FormEvent } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: "8px" },
  hint: { color: v5.ink2, fontSize: "12.5px", lineHeight: 1.5, margin: 0 },
  fail: { color: v5.danger, fontSize: "12.5px", lineHeight: 1.5, margin: 0 },
  muted: { color: v5.ink3, fontSize: "12px", lineHeight: 1.5, margin: 0 },
  row: { alignItems: "stretch", display: "flex", gap: "8px" },
  code: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    flexGrow: 1,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    lineHeight: 1.4,
    minWidth: 0,
    overflowWrap: "anywhere",
    paddingBlock: "8px",
    paddingInline: "10px",
  },
  input: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    flexGrow: 1,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    height: "38px",
    minWidth: 0,
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingInline: "12px",
  },
  button: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov, ":disabled": "transparent" },
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: "12.5px",
    fontWeight: 500,
    height: "38px",
    justifyContent: "center",
    opacity: { default: 1, ":disabled": 0.55 },
    paddingInline: "12px",
  },
  form: { display: "flex", flexDirection: "column", gap: "8px" },
  label: { color: v5.ink2, display: "flex", flexDirection: "column", gap: "6px", fontSize: "12px" },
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
            <button
              type="button"
              aria-label="Copy sign-in link"
              {...stylex.props(styles.button)}
              onClick={() => void copyLink(authUrl)}
            >
              {copyFailed ? "Copy failed" : "Copy"}
            </button>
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
            <input
              type="text"
              placeholder="rumik://auth/callback?…"
              autoComplete="off"
              spellCheck={false}
              value={returnLink}
              onChange={(event) => setReturnLink(event.target.value)}
              {...stylex.props(styles.input)}
            />
            <button
              type="submit"
              disabled={busy || returnLink.trim() === ""}
              {...stylex.props(styles.button)}
            >
              Finish sign-in
            </button>
          </div>
        </label>
      </form>
    </div>
  );
}

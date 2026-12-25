import * as stylex from "@stylexjs/stylex";
import { useId, useState, type FormEvent } from "react";
import { AuthScreenFrame, Button, Input } from "@rumik/web-ui";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { signUpErrorMessage, signInErrorMessage } from "@/lib/oauth-errors";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "18px",
    maxWidth: "520px",
    padding: "28px",
    width: "100%",
  },
  header: { display: "flex", flexDirection: "column", gap: "6px" },
  heading: {
    color: v5.ink,
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.25,
    margin: 0,
  },
  note: { color: v5.ink2, fontSize: typeScale.ui, lineHeight: 1.55, margin: 0 },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  field: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  label: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
  // The pre-session fields and their action are 38 px tall.
  input: { height: "38px" },
  primary: { fontWeight: 600, height: "38px", width: "100%" },
  quiet: {
    alignSelf: "center",
    backgroundColor: "transparent",
    borderWidth: 0,
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  error: { color: v5.danger, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
});

export type InlineSignUpClient = {
  signUp?: {
    email(input: { name: string; email: string; password: string; callbackURL?: string }): Promise<{
      data: unknown;
      error: { code?: string; status?: number; message?: string } | null;
    }>;
  };
};

/** Desktop-only email sign-up for a self-hosted workspace with no web app to open. */
export function InlineSignUpScreen({
  authClient,
  onBeforeSignIn,
  onBack,
}: {
  authClient: InlineSignUpClient;
  onBeforeSignIn?: () => void;
  onBack: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const headingId = useId();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!authClient.signUp) {
      setError("This workspace does not support creating an account here.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onBeforeSignIn?.();
      const result = await authClient.signUp.email({
        name,
        email,
        password,
        callbackURL: "/",
      });
      if (result.error) setError(signUpErrorMessage(result.error));
      else setSent(true);
    } catch (cause) {
      setError(signInErrorMessage({ message: cause instanceof Error ? cause.message : undefined }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthScreenFrame>
      <section {...stylex.props(styles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(styles.header)}>
          <h2 id={headingId} {...stylex.props(styles.heading)}>
            Create an account
          </h2>
          {sent ? (
            <p {...stylex.props(styles.note)}>Check your email for a verification link.</p>
          ) : (
            <p {...stylex.props(styles.note)}>Sign up with your email address.</p>
          )}
        </div>
        {sent ? (
          <button type="button" {...stylex.props(styles.quiet)} onClick={() => onBack()}>
            Back to sign in
          </button>
        ) : (
          <form {...stylex.props(styles.form)} onSubmit={(event) => void submit(event)}>
            <div {...stylex.props(styles.field)}>
              <label htmlFor={nameId} {...stylex.props(styles.label)}>
                Name
              </label>
              <Input
                id={nameId}
                type="text"
                autoComplete="name"
                required
                minLength={2}
                disabled={busy}
                value={name}
                onChange={(event) => setName(event.target.value)}
                style={styles.input}
              />
            </div>
            <div {...stylex.props(styles.field)}>
              <label htmlFor={emailId} {...stylex.props(styles.label)}>
                Email
              </label>
              <Input
                id={emailId}
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                required
                disabled={busy}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                style={styles.input}
              />
            </div>
            <div {...stylex.props(styles.field)}>
              <label htmlFor={passwordId} {...stylex.props(styles.label)}>
                Password
              </label>
              <Input
                id={passwordId}
                type="password"
                autoComplete="new-password"
                placeholder="At least 8 characters"
                required
                minLength={8}
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                style={styles.input}
              />
            </div>
            {error === null ? null : (
              <p role="alert" {...stylex.props(styles.error)}>
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy} style={styles.primary}>
              Create account
            </Button>
            <button type="button" {...stylex.props(styles.quiet)} onClick={() => onBack()}>
              Back to sign in
            </button>
          </form>
        )}
      </section>
    </AuthScreenFrame>
  );
}

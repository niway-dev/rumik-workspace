import * as stylex from "@stylexjs/stylex";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { AuthScreenFrame, authStyles } from "./auth-screen-frame";

export type TwoStepError = { code?: string; status?: number; message?: string };

export type TwoStepAnswer = { data?: unknown; error: TwoStepError | null };

export function asksForSecondStep(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "twoFactorRedirect" in data &&
    data.twoFactorRedirect === true
  );
}

export type TwoStepCodeClient = {
  verifyTotp(input: { code: string }): Promise<TwoStepAnswer>;
  verifyBackupCode(input: { code: string }): Promise<TwoStepAnswer>;
};

const ATTEMPT_OVER: Record<string, string> = {
  INVALID_TWO_FACTOR_COOKIE: "This sign-in attempt expired. Sign in again.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many wrong codes. Sign in again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. This account is locked for 15 minutes.",
};

const WRONG_CODE: Record<string, string> = {
  INVALID_CODE: "That code is not right. Check your authenticator app and try again.",
  INVALID_BACKUP_CODE: "That recovery code is not right, or it was already used.",
};

const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const FAILED = "Something went wrong. Try again.";
const OFFLINE = "Can't reach the server. Check your connection and try again.";
const UNFINISHED = "Your code was accepted, but signing in did not finish.";

export type TwoStepCodeCardProps = {
  // Pass the auth client itself, never its `twoFactor`: docs/features/auth.md, "Gotchas".
  client: { twoFactor: TwoStepCodeClient };
  onVerified: (data: unknown) => void | Promise<void>;
  onBack: () => void;
  notice?: ReactNode;
};

export function TwoStepCodeCard({ client, onVerified, onBack, notice }: TwoStepCodeCardProps) {
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState<{ data: unknown } | null>(null);
  const headingId = useId();
  const codeId = useId();

  const refuse = (refusal: TwoStepError): void => {
    const ended = ATTEMPT_OVER[refusal.code ?? ""];
    if (ended !== undefined) {
      setOver(ended);
      return;
    }
    setCode("");
    setError(WRONG_CODE[refusal.code ?? ""] ?? (refusal.status === 429 ? TOO_MANY : FAILED));
  };

  const finish = async (data: unknown): Promise<void> => {
    try {
      await onVerified(data);
    } catch {
      setAccepted({ data });
    }
  };

  const verify = async (): Promise<void> => {
    let answer: TwoStepAnswer;
    try {
      answer = recovery
        ? await client.twoFactor.verifyBackupCode({ code: code.trim() })
        : await client.twoFactor.verifyTotp({ code });
    } catch {
      setError(OFFLINE);
      return;
    }
    if (answer.error) refuse(answer.error);
    else await finish(answer.data);
  };

  const whileBusy = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void whileBusy(verify);
  };

  const useRecovery = (next: boolean): void => {
    setRecovery(next);
    setCode("");
    setError(null);
  };

  const asking = over === null && accepted === null;
  const alert = over ?? (accepted === null ? error : UNFINISHED);

  return (
    <AuthScreenFrame>
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(authStyles.headerStack)}>
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            Two-step sign-in
          </h2>
          {asking ? (
            <p {...stylex.props(authStyles.note)}>
              {recovery
                ? "Enter one of the recovery codes you saved. Each code works once."
                : "Enter the 6-digit code from your authenticator app."}
            </p>
          ) : null}
        </div>
        {notice}
        {asking ? (
          <form {...stylex.props(authStyles.form)} onSubmit={submit}>
            <div {...stylex.props(authStyles.field)}>
              <label htmlFor={codeId} {...stylex.props(authStyles.fieldLabel)}>
                {recovery ? "Recovery code" : "Code"}
              </label>
              <Input
                key={recovery ? "recovery" : "app"}
                id={codeId}
                type="text"
                inputMode={recovery ? "text" : "numeric"}
                autoComplete={recovery ? "off" : "one-time-code"}
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                required
                disabled={busy}
                value={code}
                onChange={(event) =>
                  setCode(
                    recovery
                      ? event.target.value
                      : event.target.value.replace(/\D/g, "").slice(0, 6),
                  )
                }
                style={[authStyles.input, authStyles.inputMono]}
              />
            </div>
            <Button size="lg" type="submit" disabled={busy} style={authStyles.buttonFull}>
              Verify
            </Button>
          </form>
        ) : null}
        {alert === null ? null : (
          <p role="alert" {...stylex.props(authStyles.errorText)}>
            {alert}
          </p>
        )}
        {accepted === null ? null : (
          <Button
            size="lg"
            type="button"
            disabled={busy}
            style={authStyles.buttonFull}
            onClick={() => void whileBusy(() => finish(accepted.data))}
          >
            Try again
          </Button>
        )}
        {asking ? (
          <button
            type="button"
            {...stylex.props(authStyles.quietBtn, authStyles.selfCenter)}
            onClick={() => useRecovery(!recovery)}
          >
            {recovery ? "Use your authenticator app" : "Use a recovery code"}
          </button>
        ) : null}
        {over === null ? (
          <button
            type="button"
            {...stylex.props(authStyles.quietBtn, authStyles.selfCenter)}
            onClick={() => onBack()}
          >
            Back to sign in
          </button>
        ) : (
          <Button size="lg" type="button" style={authStyles.buttonFull} onClick={() => onBack()}>
            Back to sign in
          </Button>
        )}
      </section>
    </AuthScreenFrame>
  );
}

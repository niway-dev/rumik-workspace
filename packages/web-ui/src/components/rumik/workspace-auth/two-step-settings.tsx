import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { encode } from "uqr";

import { useUiCopy, type UiCopy } from "../../../lib/copy/context";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { SettingsRow } from "../settings/settings-page";
import type { TwoStepAnswer, TwoStepError } from "./two-step-code-card";

export type TwoStepSettingsClient = {
  listAccounts(): Promise<{
    data: readonly { providerId: string }[] | null;
    error: TwoStepError | null;
  }>;
  twoFactor: {
    enable(input: { password: string }): Promise<{
      data: { method?: string; totpURI?: string; backupCodes?: string[] } | null;
      error: TwoStepError | null;
    }>;
    verifyTotp(input: { code: string }): Promise<TwoStepAnswer>;
    disable(input: { password: string }): Promise<TwoStepAnswer>;
    generateBackupCodes(input: { password: string }): Promise<{
      data: { backupCodes: string[] } | null;
      error: TwoStepError | null;
    }>;
  };
};

type PasswordAction = "enable" | "disable" | "regenerate";

type Step =
  | { kind: "idle" }
  | { kind: "password"; action: PasswordAction }
  | { kind: "scan"; totpURI: string; codes: string[] }
  | { kind: "codes"; codes: string[] };

const IDLE: Step = { kind: "idle" };

const styles = stylex.create({
  body: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "16px",
  },
  note: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  form: { display: "flex", flexDirection: "column", gap: "10px", maxWidth: "320px" },
  field: { display: "flex", flexDirection: "column", gap: "6px" },
  label: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
  mono: { fontFamily: v5.fontMono },
  actions: { display: "flex", flexWrap: "wrap", gap: "8px" },
  status: { color: v5.ink2 },
  error: { color: v5.danger, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  qr: { borderRadius: radii.control, display: "block", height: "176px", width: "176px" },
  key: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    margin: 0,
    overflowWrap: "anywhere",
    userSelect: "all",
  },
  codes: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "grid",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    gap: "6px 24px",
    gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
    listStyle: "none",
    margin: 0,
    padding: "12px",
    userSelect: "text",
  },
  heading: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 600, margin: 0 },
});

function messageOf(error: TwoStepError, words: UiCopy["twoStep"]): string {
  if (error.code === "INVALID_PASSWORD") return words.wrongPassword;
  if (error.code === "INVALID_CODE") return words.wrongCode;
  if (error.code === "ACCOUNT_TEMPORARILY_LOCKED") return words.locked;
  if (error.status === 429) return words.tooMany;
  return words.failed;
}

export type TwoStepSettingsProps = {
  client: TwoStepSettingsClient;
  enabled: boolean | null;
  label: string;
  settingId?: string;
};

export function TwoStepSettings({ client, enabled, label, settingId }: TwoStepSettingsProps) {
  const copy = useUiCopy();
  const words = copy.twoStep;
  const [providers, setProviders] = useState<readonly string[] | "loading" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<Step>(IDLE);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const inputId = useId();

  useEffect(() => {
    let current = true;
    setProviders("loading");
    client
      .listAccounts()
      .then((answer) => {
        if (!current) return;
        setProviders(answer.data?.map((account) => account.providerId) ?? "failed");
      })
      .catch(() => {
        if (current) setProviders("failed");
      });
    return () => {
      current = false;
    };
  }, [client, attempt]);

  const go = (next: Step): void => {
    setStep(next);
    setValue("");
    setError(null);
    setCopied("no");
  };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch {
      setError(words.offline);
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = (action: PasswordAction) =>
    run(async () => {
      const password = value;
      if (action === "disable") {
        const answer = await client.twoFactor.disable({ password });
        if (answer.error) setError(messageOf(answer.error, words));
        else go(IDLE);
        return;
      }
      if (action === "enable") {
        const answer = await client.twoFactor.enable({ password });
        const { totpURI, backupCodes } = answer.data ?? {};
        if (answer.error || !totpURI || !backupCodes) {
          setError(messageOf(answer.error ?? {}, words));
        } else go({ kind: "scan", totpURI, codes: backupCodes });
        return;
      }
      const answer = await client.twoFactor.generateBackupCodes({ password });
      if (answer.error || !answer.data) setError(messageOf(answer.error ?? {}, words));
      else go({ kind: "codes", codes: answer.data.backupCodes });
    });

  const confirm = (codes: string[]) =>
    run(async () => {
      const answer = await client.twoFactor.verifyTotp({ code: value });
      if (answer.error) {
        setValue("");
        setError(messageOf(answer.error, words));
      } else go({ kind: "codes", codes });
    });

  const copyCodes = async (codes: string[]): Promise<void> => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  };

  const googleOnly = typeof providers !== "string" && !providers.includes("credential");
  const googleLinked = typeof providers !== "string" && providers.includes("google");
  const hint = googleOnly
    ? words.googleOnly
    : googleLinked
      ? `${words.description} ${words.googleLinked}`
      : words.description;

  const cancel = (
    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => go(IDLE)}>
      {copy.common.cancel}
    </Button>
  );
  const alert =
    error === null ? null : (
      <p role="alert" {...stylex.props(styles.error)}>
        {error}
      </p>
    );
  const onSubmit = (work: () => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    void work();
  };

  let control: ReactNode = null;
  if (providers === "loading") {
    control = <span {...stylex.props(styles.status)}>{copy.common.loading}</span>;
  } else if (providers === "failed") {
    control = (
      <>
        <span role="alert" {...stylex.props(styles.status)}>
          {words.checkFailed}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}>
          {copy.common.retry}
        </Button>
      </>
    );
  } else if (!googleOnly && enabled === null) {
    control = <span {...stylex.props(styles.status)}>{copy.common.loading}</span>;
  } else if (!googleOnly) {
    control = (
      <>
        <span {...stylex.props(styles.status)}>{enabled ? words.on : words.off}</span>
        {step.kind !== "idle" ? null : enabled ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => go({ kind: "password", action: "regenerate" })}
            >
              {words.newCodes}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => go({ kind: "password", action: "disable" })}
            >
              {words.turnOff}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={() => go({ kind: "password", action: "enable" })}
          >
            {words.turnOn}
          </Button>
        )}
      </>
    );
  }

  let body: ReactNode = null;
  if (step.kind === "password") {
    const prompt = {
      enable: words.passwordToTurnOn,
      disable: words.passwordToTurnOff,
      regenerate: words.passwordForCodes,
    }[step.action];
    body = (
      <form {...stylex.props(styles.form)} onSubmit={onSubmit(() => submitPassword(step.action))}>
        <p {...stylex.props(styles.note)}>{prompt}</p>
        <div {...stylex.props(styles.field)}>
          <label htmlFor={inputId} {...stylex.props(styles.label)}>
            {words.password}
          </label>
          <Input
            key="password"
            id={inputId}
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            disabled={busy}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
        {alert}
        <div {...stylex.props(styles.actions)}>
          <Button type="submit" size="sm" disabled={busy}>
            {words.continue}
          </Button>
          {cancel}
        </div>
      </form>
    );
  } else if (step.kind === "scan") {
    body = (
      <>
        <p {...stylex.props(styles.note)}>{words.scan}</p>
        <QrCode text={step.totpURI} label={words.qrLabel} />
        <div {...stylex.props(styles.field)}>
          <span {...stylex.props(styles.label)}>{words.key}</span>
          <p {...stylex.props(styles.key)}>{keyOf(step.totpURI)}</p>
        </div>
        <form {...stylex.props(styles.form)} onSubmit={onSubmit(() => confirm(step.codes))}>
          <div {...stylex.props(styles.field)}>
            <label htmlFor={inputId} {...stylex.props(styles.label)}>
              {words.code}
            </label>
            <Input
              key="code"
              id={inputId}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              disabled={busy}
              value={value}
              onChange={(event) => setValue(event.target.value.replace(/\D/g, "").slice(0, 6))}
              style={styles.mono}
            />
          </div>
          {alert}
          <div {...stylex.props(styles.actions)}>
            <Button type="submit" size="sm" disabled={busy}>
              {words.confirm}
            </Button>
            {cancel}
          </div>
        </form>
      </>
    );
  } else if (step.kind === "codes") {
    body = (
      <>
        <h3 {...stylex.props(styles.heading)}>{words.codesTitle}</h3>
        <p {...stylex.props(styles.note)}>{words.codesNote}</p>
        <ul {...stylex.props(styles.codes)}>
          {step.codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        {copied === "failed" ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {words.copyFailed}
          </p>
        ) : null}
        <div {...stylex.props(styles.actions)}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copyCodes(step.codes)}
          >
            {copied === "yes" ? words.copied : words.copyCodes}
          </Button>
          <Button type="button" size="sm" onClick={() => go(IDLE)}>
            {words.saved}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <SettingsRow settingId={settingId} label={label} hint={hint}>
        {control}
      </SettingsRow>
      {body === null ? null : <div {...stylex.props(styles.body)}>{body}</div>}
    </>
  );
}

function keyOf(totpURI: string): string {
  const secret = new URL(totpURI).searchParams.get("secret") ?? "";
  return secret.match(/.{1,4}/g)?.join(" ") ?? "";
}

// Draw it here and keep it black on white: docs/features/auth.md, "How it works".
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, data } = encode(text, { ecc: "M", border: 4 });
  const dark = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      {...stylex.props(styles.qr)}
    >
      <rect width={size} height={size} fill="white" />
      <path d={dark} fill="black" />
    </svg>
  );
}

import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { DeploymentIdentity, DeploymentMode } from "@rumik/domain/deployment";
import { v5 } from "@rumik/tokens/v5.stylex";

import { AuthScreenFrame, authStyles } from "./auth-screen-frame";
import { WorkspaceIdentityCard } from "./workspace-identity-card";

const styles = stylex.create({
  alertRow: {
    alignItems: "flex-start",
    color: v5.ink,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    lineHeight: 1.55,
  },
  alertDot: {
    backgroundColor: v5.danger,
    borderRadius: "50%",
    flexShrink: 0,
    height: "6px",
    marginTop: "6px",
    width: "6px",
  },
  alertText: { margin: 0 },
});

export type JoinFoundResult = {
  identity: Pick<DeploymentIdentity, "name" | "logoUrl">;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
};

export type JoinLookupResult =
  | { status: "idle" }
  | { status: "probing" }
  | ({ status: "found" } & JoinFoundResult)
  | { status: "not-found" };

export type WorkspaceJoinCardProps = {
  result?: JoinLookupResult;
  initialValue?: string;
  onFind: (input: string) => void;
  onContinue: (found: JoinFoundResult) => void;
  onBack?: () => void;
  /** Desktop passes `openExternalUrl`; web keeps the anchor's own new-tab behavior. */
  onOpenDocs?: () => void;
};

const DOCS_URL = "https://rumik.dev/docs/deployment";

/** WS-Join: single invite-link-or-address input, Found identity card, exact non-Rumik alert. */
export function WorkspaceJoinCard({
  result = { status: "idle" },
  initialValue = "",
  onFind,
  onContinue,
  onBack,
  onOpenDocs,
}: WorkspaceJoinCardProps) {
  const [raw, setRaw] = useState(initialValue);
  const [submitted, setSubmitted] = useState(initialValue);
  const [staleResult, setStaleResult] = useState(false);
  const headingId = useId();
  const inputId = useId();
  const probing = result.status === "probing";
  const canFind = raw.trim() !== "" && !probing;

  useEffect(() => {
    setStaleResult(false);
  }, [result]);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!canFind) return;
    setSubmitted(raw);
    onFind(raw);
  };

  return (
    <AuthScreenFrame>
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(authStyles.headerStack)}>
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            Join a workspace
          </h2>
          <p {...stylex.props(authStyles.note)}>
            Paste the invite link your team sent you, or enter a workspace address.
          </p>
        </div>
        <form {...stylex.props(authStyles.form)} onSubmit={submit}>
          <div {...stylex.props(authStyles.field)}>
            <label htmlFor={inputId} {...stylex.props(authStyles.fieldLabel)}>
              Invite link or workspace address
            </label>
            <div {...stylex.props(authStyles.inputRow)}>
              <input
                id={inputId}
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="rumik.dev/join#…  or  https://…"
                value={raw}
                onChange={(event) => {
                  setRaw(event.target.value);
                  setStaleResult(true);
                }}
                {...stylex.props(authStyles.input, authStyles.inputMono)}
              />
              <button type="submit" disabled={!canFind} {...stylex.props(authStyles.outlineBtn)}>
                Find
              </button>
            </div>
          </div>
        </form>
        {result.status === "found" && !staleResult && raw === submitted ? (
          <>
            <WorkspaceIdentityCard
              identity={result.identity}
              deploymentOrigin={result.deploymentOrigin}
              displayMode={result.displayMode}
              host={result.host}
              found
              action={<span {...stylex.props(authStyles.foundTag)}>Found</span>}
            />
            <button
              type="button"
              {...stylex.props(authStyles.primaryBtn, authStyles.buttonFull)}
              onClick={() => onContinue(result)}
            >
              Continue to {result.identity.name}
            </button>
          </>
        ) : null}
        {result.status === "not-found" && !staleResult && raw === submitted ? (
          <div role="alert" {...stylex.props(styles.alertRow)}>
            <span {...stylex.props(styles.alertDot)} aria-hidden="true" />
            <p {...stylex.props(styles.alertText)}>
              <strong>No Rumik workspace answers there.</strong> Check the link with whoever invited
              you. The invite may also have expired.
            </p>
          </div>
        ) : null}
        <div {...stylex.props(authStyles.cardFooter)}>
          {onBack === undefined ? null : (
            <button type="button" {...stylex.props(authStyles.quietBtn)} onClick={() => onBack()}>
              Back
            </button>
          )}
          <a
            href={DOCS_URL}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(authStyles.quietBtn)}
            onClick={(event) => {
              if (onOpenDocs === undefined) return;
              event.preventDefault();
              onOpenDocs();
            }}
          >
            Setting one up for your team? Host Rumik on your own Convex
          </a>
        </div>
      </section>
    </AuthScreenFrame>
  );
}

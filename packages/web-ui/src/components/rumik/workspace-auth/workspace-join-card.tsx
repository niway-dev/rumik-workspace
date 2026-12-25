import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { DeploymentIdentity, DeploymentMode } from "@rumik/domain/deployment";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { AuthScreenFrame, authStyles } from "./auth-screen-frame";
import { WorkspaceIdentityCard } from "./workspace-identity-card";

const styles = stylex.create({
  alertRow: {
    alignItems: "flex-start",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.label,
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
  actions: { display: "flex", flexDirection: "column", gap: "10px" },
  // An anchor drawn as a Button keeps the button's look: no underline, the full row.
  linkButton: {
    textDecorationLine: "none",
    width: "100%",
  },
});

export type JoinFoundResult = {
  identity: Pick<DeploymentIdentity, "name" | "logoUrl">;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  /** The workspace's web app host, shown as a second self-hosted mono line when present. */
  secondaryHost?: string | null;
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
  /** Overrides the default `Continue to {name}` primary CTA label. */
  continueLabel?: string;
  /** Renders the primary CTA as a link to this URL instead of a button. */
  continueHref?: string;
  /** Optional secondary link under the primary CTA in the Found state (desktop handoff, download). */
  secondaryLabel?: string;
  secondaryHref?: string;
  secondaryNewTab?: boolean;
  onBack?: () => void;
  /** Desktop passes `openExternalUrl`; web keeps the anchor's own new-tab behavior. */
  onOpenDocs?: () => void;
};

const DOCS_URL = "https://rumik.dev/docs/deployment";

export type WorkspaceJoinOutcomeCardProps =
  | { status: "not-found" }
  | {
      status: "found";
      identity: Pick<DeploymentIdentity, "name" | "logoUrl">;
      deploymentOrigin: string;
      /** Resolved by the caller with `resolveDisplayMode`. */
      displayMode: DeploymentMode;
      /** Exact normalized host, punycode preserved. */
      host: string;
      secondaryHost?: string | null;
      primaryLabel: string;
      primaryHref: string;
      secondaryLabel?: string;
      secondaryHref?: string;
      secondaryNewTab?: boolean;
    };

/** Static `/join` outcomes: Found identity card with explicit links, or the exact non-Rumik alert. */
export function WorkspaceJoinOutcomeCard(props: WorkspaceJoinOutcomeCardProps) {
  const headingId = useId();
  if (props.status === "not-found") {
    return (
      <AuthScreenFrame>
        <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
          <div {...stylex.props(authStyles.headerStack)}>
            <h2 id={headingId} {...stylex.props(authStyles.heading)}>
              Join a workspace
            </h2>
          </div>
          <div role="alert" {...stylex.props(styles.alertRow)}>
            <span {...stylex.props(styles.alertDot)} aria-hidden="true" />
            <p {...stylex.props(styles.alertText)}>
              <strong>No Rumik workspace answers there.</strong> Check the link with whoever invited
              you. The invite may also have expired.
            </p>
          </div>
        </section>
      </AuthScreenFrame>
    );
  }
  return (
    <AuthScreenFrame>
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(authStyles.headerStack)}>
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            Join a workspace
          </h2>
        </div>
        <WorkspaceIdentityCard
          identity={props.identity}
          deploymentOrigin={props.deploymentOrigin}
          displayMode={props.displayMode}
          host={props.host}
          secondaryHost={props.secondaryHost ?? null}
          found
        />
        <div {...stylex.props(styles.actions)}>
          <Button size="lg" render={<a href={props.primaryHref} />} style={styles.linkButton}>
            {props.primaryLabel}
          </Button>
          {props.secondaryLabel !== undefined && props.secondaryHref !== undefined ? (
            <Button
              variant="outline"
              size="lg"
              render={
                <a
                  href={props.secondaryHref}
                  {...(props.secondaryNewTab
                    ? { target: "_blank", rel: "noopener noreferrer" }
                    : {})}
                />
              }
              style={styles.linkButton}
            >
              {props.secondaryLabel}
            </Button>
          ) : null}
        </div>
      </section>
    </AuthScreenFrame>
  );
}

/** WS-Join: single invite-link-or-address input, Found identity card, exact non-Rumik alert. */
export function WorkspaceJoinCard({
  result = { status: "idle" },
  initialValue = "",
  onFind,
  onContinue,
  continueLabel,
  continueHref,
  secondaryLabel,
  secondaryHref,
  secondaryNewTab = false,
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
              <Input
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
                style={[authStyles.input, authStyles.inputMono]}
              />
              <Button variant="outline" size="lg" type="submit" disabled={!canFind}>
                Find
              </Button>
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
              secondaryHost={result.secondaryHost ?? null}
              found
              action={<span {...stylex.props(authStyles.foundTag)}>Found</span>}
            />
            <div {...stylex.props(styles.actions)}>
              {continueHref !== undefined ? (
                <Button size="lg" render={<a href={continueHref} />} style={styles.linkButton}>
                  {continueLabel ?? `Continue to ${result.identity.name}`}
                </Button>
              ) : (
                <Button
                  size="lg"
                  type="button"
                  style={authStyles.buttonFull}
                  onClick={() => onContinue(result)}
                >
                  {continueLabel ?? `Continue to ${result.identity.name}`}
                </Button>
              )}
              {secondaryLabel !== undefined && secondaryHref !== undefined ? (
                <Button
                  variant="outline"
                  size="lg"
                  render={
                    <a
                      href={secondaryHref}
                      {...(secondaryNewTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                    />
                  }
                  style={styles.linkButton}
                >
                  {secondaryLabel}
                </Button>
              ) : null}
            </div>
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

import * as stylex from "@stylexjs/stylex";
import { ShieldCheck } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import {
  isDeploymentSlug,
  type DeploymentIdentity,
  type DeploymentMode,
} from "@rumik/domain/deployment";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

import { AuthScreenFrame, authStyles } from "./auth-screen-frame";
import { WorkspaceMark } from "./workspace-mark";

const styles = stylex.create({
  shieldCard: {
    alignItems: "flex-start",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    gap: "10px",
    padding: "12px",
  },
  shieldIcon: { color: v5.ink2, flexShrink: 0, marginTop: "2px" },
  shieldContent: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  shieldTitle: { color: v5.ink, fontSize: "12.5px", fontWeight: 600 },
  shieldBody: {
    color: v5.ink2,
    fontSize: "12px",
    lineHeight: 1.5,
    margin: 0,
  },
  actions: { display: "flex", flexDirection: "column", gap: "10px" },
});

export type InvitePreview = {
  workspaceName: string;
  role: string;
  invitedByName: string;
  emailHint: string;
  expired: boolean;
  teamNames: readonly string[];
};

export type InviteAccountInput = {
  name: string;
  email: string;
  password: string;
};

export type WorkspaceInviteCardProps = {
  identity: Pick<DeploymentIdentity, "name" | "logoUrl" | "authMethods">;
  deploymentOrigin: string;
  /** Resolved by the caller with `resolveDisplayMode`. */
  displayMode: DeploymentMode;
  /** Exact normalized host, punycode preserved. */
  host: string;
  preview: InvitePreview | null;
  /** Present when a session already exists on this deployment. */
  signedInEmail?: string | null;
  /** Target only (slug or host), never the invite token. */
  openedFromTarget?: string | null;
  notice?: ReactNode;
  error?: ReactNode;
  busy?: boolean;
  onGoogleSignIn?: () => void;
  onCreateAccount: (input: InviteAccountInput) => void;
  onAccept?: () => void;
  onSignOutAndSwitch?: () => void;
  onSignIn?: () => void;
  onBack?: () => void;
  onGoToRumik?: () => void;
};

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
// oxlint-disable-next-line no-control-regex
const TARGET_STOP = /[/?#\s\u0000-\u001f\u007f]|%2f/i;
const JOIN_LINK_PREFIX = /^(?:(?:https?:\/\/)?rumik\.dev\/join#|rumik:\/\/join#)/i;
const OTHER_JOIN_LINK = /^(?:(?:https?:\/\/)?rumik\.dev\/join(?:[?#]|$)|rumik:\/\/join(?:[?#]|$))/i;
const BARE_SCHEMES = new Set(["https:", "http:", "rumik:"]);
const HOST_LIKE = /^[A-Za-z0-9.:[\]-]+$/;

function isHostTarget(value: string): boolean {
  if (!HOST_LIKE.test(value)) return false;
  try {
    const url = new URL(`https://${value}`);
    return (
      url.host === value &&
      url.pathname === "/" &&
      (url.hostname === "localhost" || url.hostname.startsWith("[") || url.hostname.includes("."))
    );
  } catch {
    return false;
  }
}

function provenanceTarget(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const prefix = JOIN_LINK_PREFIX.exec(trimmed);
  if (prefix === null && OTHER_JOIN_LINK.test(trimmed)) return "";
  const afterPrefix = prefix === null ? trimmed : trimmed.slice(prefix[0].length);
  const stop = afterPrefix.search(TARGET_STOP);
  const candidate = stop === -1 ? afterPrefix : afterPrefix.slice(0, stop);
  if (candidate === "" || candidate.includes("%")) return "";
  if (BARE_SCHEMES.has(candidate)) return "";
  if (!isDeploymentSlug(candidate)) {
    if (TOKEN_SHAPE.test(candidate) || !isHostTarget(candidate)) return "";
  }
  return candidate;
}

function rolePhrase(role: string): string {
  if (role === "admin") return "an admin";
  if (role === "member") return "a member";
  return `a ${role}`;
}

function inviteSubtitle(preview: InvitePreview): string {
  const inviter = preview.invitedByName.trim() || "A workspace admin";
  const role = rolePhrase(preview.role);
  if (preview.teamNames.length === 0) return `${inviter} invited you as ${role}.`;
  if (preview.teamNames.length === 1) {
    return `${inviter} invited you as ${role} of the ${preview.teamNames[0]} team.`;
  }
  return `${inviter} invited you as ${role} of ${preview.teamNames.join(", ")}.`;
}

/** WS-Invite: header, host-trust notice, signed-out account creation or signed-in accept. */
export function WorkspaceInviteCard({
  identity,
  deploymentOrigin,
  displayMode,
  host,
  preview,
  signedInEmail,
  openedFromTarget,
  notice,
  error,
  busy = false,
  onGoogleSignIn,
  onCreateAccount,
  onAccept,
  onSignOutAndSwitch,
  onSignIn,
  onBack,
  onGoToRumik,
}: WorkspaceInviteCardProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const headingId = useId();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const hasGoogle = identity.authMethods.includes("google");
  const hasPassword = identity.authMethods.includes("password");
  const cleanTarget =
    openedFromTarget === undefined || openedFromTarget === null
      ? ""
      : provenanceTarget(openedFromTarget);
  const provenance = cleanTarget === "" ? null : `Opened from rumik.dev/join#${cleanTarget}`;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onCreateAccount({ name, email, password });
  };

  if (preview === null) {
    return (
      <AuthScreenFrame>
        <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
          <div {...stylex.props(authStyles.headerStack, authStyles.centerStack)}>
            <h2 id={headingId} {...stylex.props(authStyles.heading)}>
              This invitation is no longer valid.
            </h2>
          </div>
          <div {...stylex.props(styles.actions)}>
            {onBack === undefined ? null : (
              <button
                type="button"
                {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
                onClick={() => onBack()}
              >
                Back
              </button>
            )}
            {onGoToRumik === undefined ? null : (
              <button
                type="button"
                {...stylex.props(authStyles.primaryBtn, authStyles.buttonFull)}
                onClick={() => onGoToRumik()}
              >
                Go to Rumik
              </button>
            )}
          </div>
        </section>
        {provenance === null ? null : <p {...stylex.props(authStyles.hostMono)}>{provenance}</p>}
      </AuthScreenFrame>
    );
  }

  return (
    <AuthScreenFrame>
      <section {...stylex.props(authStyles.card)} aria-labelledby={headingId}>
        <div {...stylex.props(authStyles.headerStack, authStyles.centerStack)}>
          <WorkspaceMark
            name={preview.workspaceName}
            logoUrl={identity.logoUrl}
            deploymentOrigin={deploymentOrigin}
            size={52}
          />
          <h2 id={headingId} {...stylex.props(authStyles.heading)}>
            Join {preview.workspaceName} on Rumik
          </h2>
          <p {...stylex.props(authStyles.note)}>{inviteSubtitle(preview)}</p>
          {preview.emailHint === "" ? null : (
            <span {...stylex.props(authStyles.hostMono)}>Invitation for {preview.emailHint}</span>
          )}
        </div>
        {displayMode === "self-hosted" ? (
          <div {...stylex.props(styles.shieldCard)}>
            <span {...stylex.props(styles.shieldIcon)} aria-hidden="true">
              <ShieldCheck size={16} aria-hidden />
            </span>
            <div {...stylex.props(styles.shieldContent)}>
              <span {...stylex.props(styles.shieldTitle)}>Self-hosted by {identity.name}</span>
              <p {...stylex.props(styles.shieldBody)}>
                This workspace runs on {identity.name}'s own Convex account, not on Rumik Cloud.
              </p>
              <span {...stylex.props(authStyles.hostMono)}>{host}</span>
            </div>
          </div>
        ) : (
          <span {...stylex.props(authStyles.hostMono)}>Hosted by Rumik</span>
        )}
        {notice}
        {preview.expired ? (
          <>
            <p {...stylex.props(authStyles.note)}>
              This invitation has expired. Ask a workspace admin for a new link.
            </p>
            {onBack === undefined ? null : (
              <button
                type="button"
                {...stylex.props(authStyles.quietBtn, authStyles.selfCenter)}
                onClick={() => onBack()}
              >
                Back
              </button>
            )}
          </>
        ) : signedInEmail ? (
          <div {...stylex.props(styles.actions)}>
            <p {...stylex.props(authStyles.note)}>
              Signed in as <strong>{signedInEmail}</strong>
            </p>
            {error === undefined || error === null ? null : (
              <p role="alert" {...stylex.props(authStyles.errorText)}>
                {error}
              </p>
            )}
            <button
              type="button"
              disabled={busy}
              {...stylex.props(authStyles.primaryBtn, authStyles.buttonFull)}
              onClick={() => onAccept?.()}
            >
              Accept invitation
            </button>
            <button
              type="button"
              disabled={busy}
              {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
              onClick={() => onSignOutAndSwitch?.()}
            >
              Sign out and switch account
            </button>
          </div>
        ) : (
          <>
            {hasGoogle ? (
              <button
                type="button"
                disabled={busy || onGoogleSignIn === undefined}
                {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
                onClick={() => onGoogleSignIn?.()}
              >
                Continue with Google
              </button>
            ) : null}
            {hasGoogle && hasPassword ? (
              <div {...stylex.props(authStyles.separator)} role="separator">
                <span {...stylex.props(authStyles.separatorRule)} />
                <span>or with email</span>
                <span {...stylex.props(authStyles.separatorRule)} />
              </div>
            ) : null}
            {hasPassword ? (
              <form {...stylex.props(authStyles.form)} onSubmit={submit}>
                <div {...stylex.props(authStyles.field)}>
                  <label htmlFor={nameId} {...stylex.props(authStyles.fieldLabel)}>
                    Name
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    autoComplete="name"
                    required
                    minLength={2}
                    disabled={busy}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    {...stylex.props(authStyles.input)}
                  />
                </div>
                <div {...stylex.props(authStyles.field)}>
                  <label htmlFor={emailId} {...stylex.props(authStyles.fieldLabel)}>
                    Email
                  </label>
                  <input
                    id={emailId}
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    required
                    disabled={busy}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    {...stylex.props(authStyles.input)}
                  />
                </div>
                <div {...stylex.props(authStyles.field)}>
                  <label htmlFor={passwordId} {...stylex.props(authStyles.fieldLabel)}>
                    Password
                  </label>
                  <input
                    id={passwordId}
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    required
                    minLength={8}
                    disabled={busy}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    {...stylex.props(authStyles.input)}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  {...stylex.props(authStyles.primaryBtn, authStyles.buttonFull)}
                >
                  Create account and join
                </button>
              </form>
            ) : null}
            {error === undefined || error === null ? null : (
              <p role="alert" {...stylex.props(authStyles.errorText)}>
                {error}
              </p>
            )}
            {onSignIn === undefined ? null : (
              <button
                type="button"
                {...stylex.props(authStyles.quietBtn, authStyles.selfCenter)}
                onClick={() => onSignIn()}
              >
                Already have an account in {preview.workspaceName}? Sign in
              </button>
            )}
          </>
        )}
      </section>
      {provenance === null ? null : <p {...stylex.props(authStyles.hostMono)}>{provenance}</p>}
    </AuthScreenFrame>
  );
}

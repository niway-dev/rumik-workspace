import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { useEffect, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { Button, RumikMark } from "@rumik/web-ui";

import { errorData, errorMessage } from "@/lib/convex-errors";
import { reportError } from "@/lib/telemetry";

const styles = stylex.create({
  page: {
    alignItems: "center",
    backgroundColor: "var(--background)",
    boxSizing: "border-box",
    color: "var(--foreground)",
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    justifyContent: "center",
    minHeight: "60vh",
    paddingBlock: "40px",
    paddingInline: "16px",
    width: "100%",
  },
  card: {
    alignItems: "center",
    backgroundColor: "var(--card)",
    borderColor: "var(--border)",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    maxWidth: "420px",
    paddingBlock: "32px",
    paddingInline: "28px",
    textAlign: "center",
    width: "100%",
  },
  tile: {
    alignItems: "center",
    backgroundColor: "var(--secondary)",
    borderColor: "var(--border)",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    color: "var(--foreground)",
    display: "inline-flex",
    height: "40px",
    justifyContent: "center",
    width: "40px",
  },
  eyebrow: {
    color: "var(--muted-foreground)",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  title: {
    color: "var(--foreground)",
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.02em",
    lineHeight: 1.25,
    margin: 0,
  },
  description: {
    color: "var(--muted-foreground)",
    fontSize: typeScale.body,
    lineHeight: 1.55,
    margin: 0,
    maxWidth: "340px",
  },
  actions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "center",
    marginTop: "6px",
  },
});

function FallbackFrame({
  eyebrow,
  title,
  description,
  role,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  role?: "alert";
  children: ReactNode;
}) {
  return (
    <div {...stylex.props(styles.page)}>
      <section role={role} {...stylex.props(styles.card)}>
        <span {...stylex.props(styles.tile)}>
          <RumikMark size={22} />
        </span>
        <p {...stylex.props(styles.eyebrow)}>{eyebrow}</p>
        <h1 {...stylex.props(styles.title)}>{title}</h1>
        <p {...stylex.props(styles.description)}>{description}</p>
        <div {...stylex.props(styles.actions)}>{children}</div>
      </section>
    </div>
  );
}

export function NotFoundFallback() {
  return (
    <FallbackFrame
      eyebrow="404"
      title="Page not found"
      description="The page you're looking for doesn't exist or has moved."
    >
      <Button render={<Link to="/" />}>Go home</Button>
    </FallbackFrame>
  );
}

function describeRouteError(error: unknown): string {
  if (errorData(error) !== null) return errorMessage(error);
  return "An unexpected error occurred while loading this page.";
}

export function ErrorFallback({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  useEffect(() => reportError(error, { source: "route" }), [error]);
  const handleRetry = () => {
    reset();
    void router.invalidate();
  };

  return (
    <FallbackFrame
      eyebrow="Unexpected error"
      title="Something went wrong"
      description={describeRouteError(error)}
      role="alert"
    >
      <Button type="button" onClick={handleRetry}>
        Try again
      </Button>
      <Button variant="outline" render={<Link to="/" />}>
        Go home
      </Button>
    </FallbackFrame>
  );
}

export function WorkspaceRedirectError({
  retrying,
  signingOut,
  onRetry,
  onSignOut,
}: {
  retrying: boolean;
  signingOut: boolean;
  onRetry: () => void;
  onSignOut: () => void;
}) {
  return (
    <FallbackFrame
      eyebrow="Workspace error"
      title="Could not load your workspaces"
      description="We couldn't reach Rumik right now, or your session may need to be refreshed. Try again or sign out."
      role="alert"
    >
      <Button type="button" onClick={onRetry} disabled={retrying || signingOut}>
        {retrying ? "Retrying..." : "Try again"}
      </Button>
      <Button type="button" variant="outline" onClick={onSignOut} disabled={retrying || signingOut}>
        {signingOut ? "Signing out..." : "Sign out"}
      </Button>
    </FallbackFrame>
  );
}

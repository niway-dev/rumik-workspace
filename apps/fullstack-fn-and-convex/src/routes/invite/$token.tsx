import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexHttpClient } from "convex/browser";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { Muted, Notice } from "@/components/page";
import { env } from "@/env/client";
import { useSession, useSignOut } from "@/hooks/use-session";
import { errorData, errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  card: { maxWidth: "440px", textAlign: "left", width: "100%" },
  content: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  signedInAs: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: "13px",
    lineHeight: 1.45,
    margin: 0,
    paddingBlock: "8px",
    paddingInline: "12px",
  },
  email: {
    color: v5.ink,
    fontWeight: 600,
    wordBreak: "break-word",
  },
  error: {
    color: "var(--destructive)",
    fontSize: "13px",
    lineHeight: 1.45,
    margin: 0,
  },
  actions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginTop: "4px",
  },
});

export const Route = createFileRoute("/invite/$token")({
  component: InvitePage,
});

function acceptErrorCopy(error: unknown): string {
  const data = errorData(error);
  // Matches `packages/convex-api/convex/model/invitations.ts:253` ("This invitation was issued to
  // another email") until `acceptInvitation` returns a structured `reason` code.
  if (data?.code === "FORBIDDEN" && data.message.toLowerCase().includes("another email")) {
    return "This invitation was issued to a different email address. Sign out and switch to the invited account to accept it.";
  }
  return errorMessage(error);
}

export function InvitePage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const { session, isPending } = useSession();
  // Stay on `/invite/$token` after signing out so the user immediately sees Sign up / Sign in
  // carrying `?redirect=/invite/<token>` for the invited account.
  const signOut = useSignOut(undefined, { stay: true });
  // One HTTP call, not the live socket: the router client runs with `expectAuth`, which keeps the
  // socket paused until a user signs in, and this page is for people who have not.
  const preview = useQuery({
    queryKey: ["invitationPreview", token],
    queryFn: () =>
      new ConvexHttpClient(env.VITE_CONVEX_URL).query(api.invitations.previewInvitation, { token }),
    staleTime: 30_000,
  });
  const accept = useMutation(api.invitations.acceptInvitation);
  const [accepting, setAccepting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  if (preview.isError) {
    return (
      <Notice>
        <p>Could not load this invitation. Check your connection and reload.</p>
      </Notice>
    );
  }
  if (preview.data === undefined || isPending) return <Loader />;
  if (preview.data === null) {
    return (
      <Notice>
        <p>This invitation is no longer valid.</p>
        <Link to="/">Go to Rumik</Link>
      </Notice>
    );
  }

  const invitation = preview.data;
  const redirect = `/invite/${token}`;

  const onAccept = async () => {
    setAccepting(true);
    setAcceptError(null);
    try {
      const { slug } = await accept({ token });
      await navigate({ to: "/w/$slug", params: { slug } });
    } catch (error) {
      const message = acceptErrorCopy(error);
      setAcceptError(message);
      toast.error(message);
      setAccepting(false);
    }
  };

  const onSignOut = async () => {
    setSigningOut(true);
    setAcceptError(null);
    try {
      await signOut.mutateAsync();
    } catch {
      toast.error("Could not sign out. Check your connection and try again.");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Notice>
      <Card style={styles.card}>
        <CardHeader>
          <CardTitle>Join {invitation.workspaceName}</CardTitle>
          <CardDescription>
            {invitation.invitedByName || "A workspace admin"} invited you as {invitation.role}.
          </CardDescription>
        </CardHeader>
        <CardContent style={styles.content}>
          <Muted>This invitation was sent to {invitation.emailHint}.</Muted>
          {invitation.expired ? (
            <p>This invitation has expired. Ask a workspace admin for a new link.</p>
          ) : session ? (
            <>
              <p {...stylex.props(styles.signedInAs)}>
                Signed in as <strong {...stylex.props(styles.email)}>{session.user.email}</strong>
              </p>
              {acceptError !== null ? (
                <p role="alert" {...stylex.props(styles.error)}>
                  {acceptError}
                </p>
              ) : null}
              <div {...stylex.props(styles.actions)}>
                <Button onClick={onAccept} disabled={accepting || signingOut}>
                  {accepting ? "Accepting..." : "Accept invitation"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void onSignOut()}
                  disabled={accepting || signingOut}
                >
                  {signingOut ? "Signing out..." : "Sign out & switch account"}
                </Button>
              </div>
            </>
          ) : (
            <div {...stylex.props(styles.actions)}>
              <Button render={<Link to="/auth/signup" search={{ redirect }} />}>Sign up</Button>
              <Button variant="outline" render={<Link to="/auth/login" search={{ redirect }} />}>
                Sign in
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </Notice>
  );
}

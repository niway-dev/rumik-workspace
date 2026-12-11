import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexHttpClient } from "convex/browser";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { Actions, Muted, Notice } from "@/components/page";
import { env } from "@/env/client";
import { useSession } from "@/hooks/use-session";
import { errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  card: { maxWidth: "420px", width: "100%" },
});

export const Route = createFileRoute("/invite/$token")({
  component: InvitePage,
});

function InvitePage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const { session, isPending } = useSession();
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
    try {
      const { slug } = await accept({ token });
      await navigate({ to: "/w/$slug", params: { slug } });
    } catch (error) {
      toast.error(errorMessage(error));
      setAccepting(false);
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
        <CardContent>
          <Muted>This invitation was sent to {invitation.emailHint}.</Muted>
          {invitation.expired ? (
            <p>This invitation has expired. Ask a workspace admin for a new link.</p>
          ) : session ? (
            <Actions>
              <Button onClick={onAccept} disabled={accepting}>
                Accept invitation
              </Button>
            </Actions>
          ) : (
            <Actions>
              <Button render={<Link to="/auth/signup" search={{ redirect }} />}>Sign up</Button>
              <Button variant="outline" render={<Link to="/auth/login" search={{ redirect }} />}>
                Sign in
              </Button>
            </Actions>
          )}
        </CardContent>
      </Card>
    </Notice>
  );
}

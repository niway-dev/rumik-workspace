import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexHttpClient } from "convex/browser";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  AuthScreenFrame,
  WorkspaceInviteCard,
  WorkspaceJoinOutcomeCard,
  type InvitePreview,
} from "@rumik/web-ui";
import { resolveDisplayMode } from "@rumik/application/byoc";
import { api } from "@rumik/convex-api/convex/_generated/api";

import Loader from "@/components/loader";
import { env } from "@/env/client";
import { useSession, sessionKeys, useSignOut } from "@/hooks/use-session";
import { errorData, errorMessage } from "@/lib/convex-errors";
import { authClient } from "@/lib/auth/auth-client";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { buildGoogleCallbackUrls } from "@/components/auth/google-auth-button";
import { PublicThemeFrame } from "@/components/auth/public-theme-frame";
import { useIdentityDocument } from "@/components/auth/use-deployment-identity";

const styles = stylex.create({
  messageCard: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    fontSize: "13px",
    lineHeight: 1.55,
    margin: 0,
    maxWidth: "520px",
    padding: "28px",
    textAlign: "center",
    width: "100%",
  },
  noticeText: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontSize: "12.5px",
    lineHeight: 1.5,
    margin: 0,
    padding: "10px 12px",
  },
});

export const Route = createFileRoute("/invite/$token")({
  component: InvitePage,
});

function acceptErrorCopy(error: unknown): string {
  const data = errorData(error);
  // See docs/features/workspace-and-teams.md (Decisions: wrong-account invite error matching).
  if (data?.code === "FORBIDDEN" && data.message.toLowerCase().includes("another email")) {
    return "This invitation was issued to a different email address. Sign out and switch to the invited account to accept it.";
  }
  return errorMessage(error);
}

function normalizePreview(raw: unknown): InvitePreview | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.workspaceName !== "string" || typeof record.role !== "string") return null;
  return {
    workspaceName: record.workspaceName,
    role: record.role,
    invitedByName: typeof record.invitedByName === "string" ? record.invitedByName : "",
    emailHint: typeof record.emailHint === "string" ? record.emailHint : "",
    expired: record.expired === true,
    teamNames: Array.isArray(record.teamNames)
      ? record.teamNames.filter((name): name is string => typeof name === "string")
      : [],
  };
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function InvitePage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { session, isPending } = useSession();
  const signOut = useSignOut(undefined, { stay: true });
  const cloudOrigin = env.VITE_CONVEX_SITE_URL;
  const { result: identityResult, isPending: identityPending } = useIdentityDocument(cloudOrigin);
  // One HTTP call, not the live socket: the router client runs with `expectAuth`, which keeps the
  // socket paused until a user signs in, and this page is for people who have not.
  const previewQuery = useQuery({
    queryKey: ["invitationPreview", token],
    queryFn: () =>
      new ConvexHttpClient(env.VITE_CONVEX_URL).query(api.invitations.previewInvitation, { token }),
    staleTime: 30_000,
  });
  const accept = useMutation(api.invitations.acceptInvitation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const preview = previewQuery.data === undefined ? undefined : normalizePreview(previewQuery.data);
  const identity = identityResult?.ok ? identityResult.identity : null;
  const redirect = `/invite/${token}`;

  if (previewQuery.isError) {
    return (
      <PublicThemeFrame>
        <AuthScreenFrame>
          <p role="alert" {...stylex.props(styles.messageCard)}>
            Could not load this invitation. Check your connection and reload.
          </p>
        </AuthScreenFrame>
      </PublicThemeFrame>
    );
  }

  if (identityPending || isPending || preview === undefined) {
    return (
      <PublicThemeFrame>
        <Loader />
      </PublicThemeFrame>
    );
  }

  if (identity === null) {
    return (
      <PublicThemeFrame>
        <WorkspaceJoinOutcomeCard status="not-found" />
      </PublicThemeFrame>
    );
  }

  const displayMode = resolveDisplayMode(identity, cloudOrigin, cloudOrigin ? [cloudOrigin] : []);
  const host = hostOf(cloudOrigin);

  const onAccept = async () => {
    setBusy(true);
    setError(null);
    try {
      const { slug } = await accept({ token });
      await navigate({ to: "/w/$slug", params: { slug } });
    } catch (failure) {
      const message = acceptErrorCopy(failure);
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const onSignOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOut.mutateAsync();
    } catch {
      toast.error("Could not sign out. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const onCreateAccount = async (input: { name: string; email: string; password: string }) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await authClient.signUp.email({
        name: input.name,
        email: input.email,
        password: input.password,
        callbackURL: redirect,
      });
      if (result.error) {
        setError(authErrorMessage(result.error));
        return;
      }
      setNotice("Account created. Check your email for a verification link, then sign in.");
      await queryClient.invalidateQueries({ queryKey: sessionKeys.all });
      await router.invalidate();
    } catch (failure) {
      setError(
        authErrorMessage({ message: failure instanceof Error ? failure.message : undefined }),
      );
    } finally {
      setBusy(false);
    }
  };

  const onGoogleSignIn = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { callbackURL, errorCallbackURL } = buildGoogleCallbackUrls(redirect);
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL,
      });
      if (result?.error) {
        const message = authErrorMessage(result.error, "Google sign-in failed");
        setError(message);
        toast.error(message);
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Could not start Google sign-in";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicThemeFrame>
      <WorkspaceInviteCard
        identity={identity}
        deploymentOrigin={cloudOrigin}
        displayMode={displayMode}
        host={host}
        preview={preview}
        signedInEmail={session?.user.email ?? null}
        notice={
          notice === null ? undefined : (
            <p role="status" {...stylex.props(styles.noticeText)}>
              {notice}
            </p>
          )
        }
        error={error}
        busy={busy}
        onGoogleSignIn={() => void onGoogleSignIn()}
        onCreateAccount={(input) => void onCreateAccount(input)}
        onAccept={() => void onAccept()}
        onSignOutAndSwitch={() => void onSignOut()}
        onSignIn={() => void navigate({ to: "/auth/login", search: redirect ? { redirect } : {} })}
        onBack={() => void navigate({ to: "/auth/join" })}
        onGoToRumik={() => void navigate({ to: "/" })}
      />
    </PublicThemeFrame>
  );
}

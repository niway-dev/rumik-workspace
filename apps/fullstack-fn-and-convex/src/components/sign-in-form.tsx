import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { Button, TwoStepCodeCard, WorkspaceSignInCard, asksForSecondStep } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { sessionKeys } from "@/hooks/use-session";
import { env } from "@/env/client";
import { authClient } from "@/lib/auth/auth-client";
import { liftRetiredMarker } from "@/lib/sync/open-web-replica";
import { controlStyles } from "@/components/auth-shell";
import { formatCountdown, useResendVerification } from "@/hooks/use-resend-verification";
import { authErrorMessage, oauthErrorNotice } from "@/lib/auth/auth-errors";
import { buildGoogleCallbackUrls } from "@/components/auth/google-auth-button";
import { PublicThemeFrame } from "@/components/auth/public-theme-frame";
import { useCloudIdentity } from "@/components/auth/use-deployment-identity";

const styles = stylex.create({
  unverifiedBox: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  oauthNotice: {
    backgroundColor: v5.col,
    borderColor: v5.dline,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
    padding: "10px 12px",
  },
  oauthTitle: { display: "block", fontWeight: 600, marginBottom: "2px" },
});

export function isUnverifiedEmailError(error: {
  status?: number;
  code?: string;
  message?: string;
}): boolean {
  // Better Auth answers an unverified sign-in with 403 + EMAIL_NOT_VERIFIED. A bare 403 can be
  // something else (banned, forbidden origin), so the status alone never selects this prompt.
  if (typeof error.code === "string" && /^email_not_verified$/i.test(error.code)) return true;
  return (
    typeof error.message === "string" && /email.*not.*verif|verify your email/i.test(error.message)
  );
}

export default function SignInForm({
  redirect,
  oauthError,
}: {
  redirect?: string;
  /** Better Auth `?error=` code from a failed Google sign-in that returned to this page. */
  oauthError?: string;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { identity, deploymentOrigin, host, displayMode, isLoading } = useCloudIdentity();
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<ReturnType<typeof oauthErrorNotice> | null>(() =>
    oauthError === undefined ? null : oauthErrorNotice(oauthError),
  );
  const [busy, setBusy] = useState(false);
  const [secondStep, setSecondStep] = useState(false);
  const { remaining, counting, resending, resend } = useResendVerification({
    email: unverifiedEmail,
    redirect,
  });

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const finishSignIn = async (data: unknown) => {
    // A sign-out in this browser retired the member's local replica; a fresh sign-in
    // lifts that marker so the next workspace mount opens it again.
    const userId = (data as { user?: { id?: unknown } } | null | undefined)?.user?.id;
    if (typeof userId === "string") await liftRetiredMarker(env.VITE_CONVEX_URL, userId);
    // The header reads the name from this cached query, which holds `null` from before sign-in.
    await queryClient.invalidateQueries({ queryKey: sessionKeys.all });
    await router.invalidate();
    toast.success("Sign in successful");
  };

  const signIn = async ({ email, password }: { email: string; password: string }) => {
    setBusy(true);
    setUnverifiedEmail(null);
    setOauthNotice(null);
    try {
      await authClient.signIn.email(
        { email, password },
        {
          onSuccess: async (context) => {
            if (asksForSecondStep(context.data)) setSecondStep(true);
            else await finishSignIn(context.data);
          },
          onError: (error) => {
            if (isUnverifiedEmailError(error.error)) setUnverifiedEmail(email);
            toast.error(authErrorMessage(error.error));
          },
        },
      );
    } finally {
      setBusy(false);
    }
  };

  const google = async () => {
    setBusy(true);
    setUnverifiedEmail(null);
    setOauthNotice(null);
    let failed = false;
    try {
      const { callbackURL, errorCallbackURL } = buildGoogleCallbackUrls(redirect);
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL,
      });
      if (result?.error) {
        failed = true;
        toast.error(authErrorMessage(result.error, "Google sign-in failed"));
      }
    } catch (error) {
      failed = true;
      toast.error(error instanceof Error ? error.message : "Could not start Google sign-in");
    }
    // On success the browser is leaving for Google; keep the form locked until the
    // back/forward cache restores the page (the `pageshow` listener resets busy).
    if (failed) setBusy(false);
  };

  const notice =
    oauthNotice === null && unverifiedEmail === null ? undefined : (
      <>
        {oauthNotice === null ? null : (
          <p role="alert" {...stylex.props(styles.oauthNotice)}>
            <strong {...stylex.props(styles.oauthTitle)}>{oauthNotice.title}</strong>
            {oauthNotice.body}
          </p>
        )}
        {unverifiedEmail === null ? null : (
          <div role="status" {...stylex.props(styles.unverifiedBox)}>
            <p {...stylex.props(controlStyles.notice)}>
              <strong {...stylex.props(controlStyles.noticeTitle)}>Email not verified yet</strong>
              Confirm the link sent to <strong>{unverifiedEmail}</strong> before signing in.
            </p>
            <Button
              type="button"
              variant="outline"
              size="lg"
              style={controlStyles.submit}
              disabled={counting || resending}
              onClick={() => void resend()}
            >
              {resending
                ? "Sending..."
                : counting
                  ? `Resend link in ${formatCountdown(remaining)}`
                  : "Resend verification email"}
            </Button>
          </div>
        )}
      </>
    );

  if (secondStep) {
    return (
      <PublicThemeFrame>
        <TwoStepCodeCard
          client={authClient}
          onVerified={finishSignIn}
          onBack={() => setSecondStep(false)}
        />
      </PublicThemeFrame>
    );
  }

  return (
    <PublicThemeFrame>
      <WorkspaceSignInCard
        identity={identity}
        deploymentOrigin={deploymentOrigin}
        displayMode={displayMode}
        host={host}
        identityLoading={isLoading}
        notice={notice}
        busy={busy}
        onGoogleSignIn={() => void google()}
        onSignIn={(credentials) => void signIn(credentials)}
        onCreateAccount={() =>
          navigate({
            to: "/auth/signup",
            ...(redirect === undefined ? {} : { search: { redirect } }),
          })
        }
        onForgotPassword={() =>
          navigate({
            to: "/auth/forgot-password",
            ...(redirect === undefined ? {} : { search: { redirect } }),
          })
        }
        onJoinWorkspace={() => navigate({ to: "/auth/join" })}
        onSelfHostedSignIn={() => navigate({ to: "/auth/join" })}
      />
    </PublicThemeFrame>
  );
}

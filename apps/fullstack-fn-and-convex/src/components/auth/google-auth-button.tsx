import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { GoogleButton } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { useCloudIdentity } from "@/components/auth/use-deployment-identity";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  divider: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    gap: "10px",
    letterSpacing: "0.02em",
    marginBlock: "2px",
  },
  line: {
    backgroundColor: v5.line,
    flex: 1,
    height: "1px",
  },
});

export function buildGoogleCallbackUrls(redirect?: string): {
  callbackURL: string;
  errorCallbackURL: string;
} {
  const target = safeRedirect(redirect);
  const query = target ? `?redirect=${encodeURIComponent(target)}` : "";
  return {
    callbackURL: `/auth/callback${query}`,
    errorCallbackURL: `/auth/login${query}`,
  };
}

export function GoogleAuthButton({ redirect }: { redirect?: string }) {
  const { identity, isLoading } = useCloudIdentity();
  const googleEnabled = identity.authMethods.includes("google");
  const [pending, setPending] = useState(false);

  // Back from Google's consent screen restores this page from the browser's back/forward cache with
  // `pending` still true, which would leave the button disabled until a reload.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const handleClick = async () => {
    setPending(true);
    try {
      const { callbackURL, errorCallbackURL } = buildGoogleCallbackUrls(redirect);
      const result = await authClient.signIn.social({
        provider: "google",
        callbackURL,
        errorCallbackURL,
      });
      if (result?.error) {
        toast.error(authErrorMessage(result.error, "Google sign-in failed"));
        setPending(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start Google sign-in");
      setPending(false);
    }
  };

  // Hidden (with its divider) until the deployment says Google works: a button that always fails
  // is worse than none, and the email form below stays the whole screen. While the identity is
  // still loading the answer is unknown, so render nothing until either source reports.
  if (isLoading || !googleEnabled) return null;

  return (
    <div {...stylex.props(styles.stack)}>
      <GoogleButton
        disabled={pending}
        label={pending ? "Redirecting to Google..." : undefined}
        onClick={() => void handleClick()}
      />
      <div {...stylex.props(styles.divider)} role="separator" aria-label="Or with email">
        <span {...stylex.props(styles.line)} />
        <span>or with email</span>
        <span {...stylex.props(styles.line)} />
      </div>
    </div>
  );
}

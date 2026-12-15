import { useQuery } from "@tanstack/react-query";
import { ConvexHttpClient } from "convex/browser";
import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import { Button } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { v5 } from "@rumik/tokens/v5.stylex";
import { env } from "@/env/client";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  button: {
    alignItems: "center",
    borderRadius: "8px",
    display: "inline-flex",
    fontSize: "13px",
    fontWeight: 500,
    gap: "9px",
    height: "36px",
    justifyContent: "center",
    width: "100%",
  },
  divider: {
    alignItems: "center",
    color: "var(--muted-foreground)",
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    gap: "10px",
    letterSpacing: "0.02em",
    marginBlock: "2px",
  },
  line: {
    backgroundColor: "var(--border)",
    flex: 1,
    height: "1px",
  },
});

function GoogleMark() {
  return (
    <svg width={15} height={15} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.44c-.28 1.48-1.12 2.74-2.38 3.58v2.98h3.85c2.25-2.07 3.58-5.13 3.58-8.8Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.85-2.98c-1.07.72-2.44 1.14-4.08 1.14-3.14 0-5.8-2.12-6.75-4.97H1.27v3.08A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.25 14.28A7.2 7.2 0 0 1 4.88 12c0-.79.14-1.56.37-2.28V6.64H1.27a12 12 0 0 0 0 10.72l3.98-3.08Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.64l3.98 3.08c.95-2.85 3.61-4.97 6.75-4.97Z"
      />
    </svg>
  );
}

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

/**
 * Whether this deployment can complete Google sign-in (`GOOGLE_CLIENT_ID` and
 * `GOOGLE_CLIENT_SECRET` set on Convex). One HTTP call, not the live socket: the router's Convex
 * client runs with `expectAuth`, which keeps the socket paused while signed out, and these screens
 * are for signed-out people.
 */
function useGoogleEnabled(): boolean {
  const providers = useQuery({
    queryKey: ["authProviders"],
    queryFn: () => new ConvexHttpClient(env.VITE_CONVEX_URL).query(api.auth.getAuthProviders, {}),
    staleTime: 5 * 60_000,
  });
  return providers.data?.google === true;
}

export function GoogleAuthButton({ redirect }: { redirect?: string }) {
  const googleEnabled = useGoogleEnabled();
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
  // is worse than none, and the email form below stays the whole screen.
  if (!googleEnabled) return null;

  return (
    <div {...stylex.props(styles.stack)}>
      <Button
        type="button"
        variant="outline"
        size="lg"
        style={styles.button}
        disabled={pending}
        onClick={() => void handleClick()}
      >
        <GoogleMark />
        {pending ? "Redirecting to Google..." : "Continue with Google"}
      </Button>
      <div {...stylex.props(styles.divider)} role="separator" aria-label="Or continue with email">
        <span {...stylex.props(styles.line)} />
        <span>or continue with email</span>
        <span {...stylex.props(styles.line)} />
      </div>
    </div>
  );
}

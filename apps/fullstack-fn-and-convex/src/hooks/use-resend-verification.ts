import { useEffect, useState } from "react";
import { toast } from "sonner";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";

/** Seconds between two resend requests; starts right after sign-up sends the initial email. */
export const RESEND_COOLDOWN_S = 60;

export function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The resend-verification-email action with its cooldown, shared by the post-sign-up screen
 * (`CheckEmail`, cooldown already running because sign-up just sent the first email) and the
 * sign-in form (no cooldown until the first resend).
 */
export function useResendVerification({
  email,
  redirect,
  startCoolingDown = false,
}: {
  email: string | null;
  redirect?: string;
  /** True when an email was just sent, so the first resend must wait out the cooldown. */
  startCoolingDown?: boolean;
}) {
  const [until, setUntil] = useState(() =>
    startCoolingDown ? Date.now() + RESEND_COOLDOWN_S * 1000 : 0,
  );
  const [now, setNow] = useState(() => Date.now());
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);

  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const counting = remaining > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [counting]);

  async function resend() {
    if (!email) return;
    setResending(true);
    const start = Date.now();
    try {
      const result = await authClient.sendVerificationEmail({
        email,
        callbackURL: safeRedirect(redirect) ?? "/",
      });
      if (result?.error) {
        toast.error(
          result.error.message || result.error.statusText || "Could not resend verification email",
        );
        return;
      }
      setNow(start);
      setUntil(start + RESEND_COOLDOWN_S * 1000);
      setResent(true);
      toast.success("Verification email sent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not resend verification email");
    } finally {
      setResending(false);
    }
  }

  return { remaining, counting, resending, resent, resend };
}

import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@rumik/web-ui";
import { controlStyles } from "@/components/auth-shell";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";

/** Seconds between two resend requests; starts right after sign-up sends the initial email. */
export const RESEND_COOLDOWN_S = 60;

export function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function webmailFor(email: string): string | null {
  const domain = email.split("@")[1]?.toLowerCase();
  return domain === "gmail.com" || domain === "googlemail.com" ? "https://mail.google.com/" : null;
}

const styles = stylex.create({
  actions: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  webmailLink: {
    alignItems: "center",
    backgroundColor: "var(--secondary)",
    borderColor: "var(--border)",
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: "var(--foreground)",
    display: "inline-flex",
    fontSize: "13px",
    fontWeight: 500,
    gap: "8px",
    height: "36px",
    justifyContent: "center",
    textDecorationLine: "none",
    width: "100%",
  },
  resendHint: {
    color: "var(--muted-foreground)",
    fontSize: "12px",
    margin: 0,
    textAlign: "center",
  },
});

export function CheckEmail({
  email,
  redirect,
  onChangeEmail,
}: {
  email: string;
  redirect?: string;
  onChangeEmail: () => void;
}) {
  const [until, setUntil] = useState(() => Date.now() + RESEND_COOLDOWN_S * 1000);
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

  async function handleResend() {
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

  const webmail = webmailFor(email);

  return (
    <div role="status" {...stylex.props(controlStyles.form)}>
      <p {...stylex.props(controlStyles.notice)}>
        <strong {...stylex.props(controlStyles.noticeTitle)}>Verify your email to continue</strong>
        We sent a verification link to <strong>{email}</strong>. Open it to confirm your address and
        finish signing in.
      </p>

      <div {...stylex.props(styles.actions)}>
        {webmail ? (
          <a
            href={webmail}
            target="_blank"
            rel="noopener noreferrer"
            {...stylex.props(styles.webmailLink)}
          >
            <Mail size={14} aria-hidden />
            Open Gmail
          </a>
        ) : null}

        <Button
          type="button"
          variant="outline"
          size="lg"
          style={controlStyles.submit}
          disabled={counting || resending}
          onClick={() => void handleResend()}
        >
          {resending
            ? "Sending..."
            : counting
              ? `Resend link in ${formatCountdown(remaining)}`
              : "Resend verification email"}
        </Button>

        {resent ? (
          <p {...stylex.props(styles.resendHint)}>
            A fresh verification link is on its way. Check spam if it does not appear within a
            minute.
          </p>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="lg"
          style={controlStyles.submit}
          onClick={onChangeEmail}
        >
          Use a different email
        </Button>
      </div>
    </div>
  );
}

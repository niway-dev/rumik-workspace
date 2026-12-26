import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { Mail } from "lucide-react";
import { Button } from "@rumik/web-ui";
import { controlStyles } from "@/components/auth-shell";
import {
  formatCountdown,
  RESEND_COOLDOWN_S,
  useResendVerification,
} from "@/hooks/use-resend-verification";

export { formatCountdown, RESEND_COOLDOWN_S };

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
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: "var(--foreground)",
    display: "inline-flex",
    fontSize: typeScale.ui,
    fontWeight: 500,
    gap: "8px",
    height: "36px",
    justifyContent: "center",
    textDecorationLine: "none",
    width: "100%",
  },
  resendHint: {
    color: "var(--muted-foreground)",
    fontSize: typeScale.small,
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
  const { remaining, counting, resending, resent, resend } = useResendVerification({
    email,
    redirect,
    startCoolingDown: true,
  });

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
          onClick={() => void resend()}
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

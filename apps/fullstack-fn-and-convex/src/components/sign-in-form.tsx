import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { v5Accent } from "@rumik/tokens/v5.stylex";
import { sessionKeys } from "@/hooks/use-session";
import { env } from "@/env/client";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";
import { liftRetiredMarker } from "@/lib/sync/open-web-replica";
import { controlStyles } from "@/components/auth-shell";
import { formatCountdown, RESEND_COOLDOWN_S } from "@/components/auth/check-email";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";

const styles = stylex.create({
  labelRow: {
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
  },
  forgotLink: {
    color: v5Accent.acc,
    fontSize: "12px",
    fontWeight: 500,
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "3px",
  },
  unverifiedBox: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
});

export function isUnverifiedEmailError(error: {
  status?: number;
  code?: string;
  message?: string;
}): boolean {
  if (error.status === 403) return true;
  if (error.code === "EMAIL_NOT_VERIFIED") return true;
  return typeof error.message === "string" && /not verified|verify your email/i.test(error.message);
}

export default function SignInForm({ redirect }: { redirect?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const [resendUntil, setResendUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [resending, setResending] = useState(false);

  const remaining = Math.max(0, Math.ceil((resendUntil - now) / 1000));
  const counting = remaining > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [counting]);

  async function handleResendVerification() {
    if (!unverifiedEmail) return;
    setResending(true);
    const start = Date.now();
    try {
      const result = await authClient.sendVerificationEmail({
        email: unverifiedEmail,
        callbackURL: safeRedirect(redirect) ?? "/",
      });
      if (result?.error) {
        toast.error(
          result.error.message || result.error.statusText || "Could not resend verification email",
        );
        return;
      }
      setNow(start);
      setResendUntil(start + RESEND_COOLDOWN_S * 1000);
      toast.success("Verification email sent");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not resend verification email");
    } finally {
      setResending(false);
    }
  }

  const form = useForm({
    defaultValues: {
      email: "",
      password: "",
    },
    onSubmit: async ({ value }) => {
      setUnverifiedEmail(null);
      await authClient.signIn.email(
        {
          email: value.email,
          password: value.password,
        },
        {
          onSuccess: async (context) => {
            // A sign-out in this browser retired the member's local replica; a fresh sign-in
            // lifts that marker so the next workspace mount opens it again.
            const userId = context.data?.user?.id;
            if (typeof userId === "string") {
              await liftRetiredMarker(env.VITE_CONVEX_URL, userId);
            }
            // The header reads the name from this cached query, which holds `null` from before sign-in.
            await queryClient.invalidateQueries({ queryKey: sessionKeys.all });
            await router.invalidate();
            toast.success("Sign in successful");
          },
          onError: (error) => {
            if (isUnverifiedEmailError(error.error)) {
              setUnverifiedEmail(value.email);
            }
            toast.error(error.error.message || error.error.statusText);
          },
        },
      );
    },
    validators: {
      onSubmit: z.object({
        email: z.email("Invalid email address"),
        password: z.string().min(8, "Password must be at least 8 characters"),
      }),
    },
  });

  return (
    <div {...stylex.props(controlStyles.form)}>
      <GoogleAuthButton redirect={redirect} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          form.handleSubmit();
        }}
        {...stylex.props(controlStyles.form)}
      >
        <form.Field name="email">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={field.name}>Email</FieldLabel>
              <Input
                id={field.name}
                name={field.name}
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                style={controlStyles.input}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>

        <form.Field name="password">
          {(field) => (
            <Field>
              <div {...stylex.props(styles.labelRow)}>
                <FieldLabel htmlFor={field.name}>Password</FieldLabel>
                <Link
                  to="/auth/forgot-password"
                  search={redirect ? { redirect } : {}}
                  {...stylex.props(styles.forgotLink)}
                >
                  Forgot password?
                </Link>
              </div>
              <Input
                id={field.name}
                name={field.name}
                type="password"
                autoComplete="current-password"
                placeholder="Your password"
                style={controlStyles.input}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>

        {unverifiedEmail !== null ? (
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
              onClick={() => void handleResendVerification()}
            >
              {resending
                ? "Sending..."
                : counting
                  ? `Resend link in ${formatCountdown(remaining)}`
                  : "Resend verification email"}
            </Button>
          </div>
        ) : null}

        <form.Subscribe>
          {(state) => (
            <Button
              type="submit"
              size="lg"
              style={controlStyles.submit}
              disabled={!state.canSubmit || state.isSubmitting}
            >
              {state.isSubmitting ? "Submitting..." : "Sign In"}
            </Button>
          )}
        </form.Subscribe>
      </form>
    </div>
  );
}

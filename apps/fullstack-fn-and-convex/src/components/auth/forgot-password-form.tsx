import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { controlStyles } from "@/components/auth-shell";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";

export function buildResetRedirectUrl(origin: string, redirect?: string): string {
  const safe = safeRedirect(redirect);
  const base = `${origin.replace(/\/+$/, "")}/auth/reset-password`;
  return safe ? `${base}?redirect=${encodeURIComponent(safe)}` : base;
}

const RESET_FAILED = "Could not request password reset";

/**
 * Returns an error message when the request did not succeed, or null on success. Any error
 * (429 rate limit, 400, 5xx, a response without a status, or a rejected fetch) counts: Better
 * Auth already returns 200 for an unknown address, so an error is never the "no such account"
 * case, and showing the confirmation for it would tell the user a link is coming when none is.
 */
async function requestReset(email: string, redirectTo: string): Promise<string | null> {
  try {
    const result = await authClient.requestPasswordReset({ email, redirectTo });
    if (result?.error) {
      const { status, message, statusText } = result.error;
      if (status === 429) return "Too many attempts. Wait a minute and try again.";
      return message || statusText || RESET_FAILED;
    }
    return null;
  } catch (error) {
    return error instanceof Error && error.message ? error.message : RESET_FAILED;
  }
}

export function ForgotPasswordForm({ redirect }: { redirect?: string }) {
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm({
    defaultValues: { email: "" },
    onSubmit: async ({ value }) => {
      const origin = typeof window === "undefined" ? "" : window.location.origin;
      const failure = await requestReset(value.email, buildResetRedirectUrl(origin, redirect));
      if (failure) {
        toast.error(failure);
        return;
      }
      // Enumeration-safe: Better Auth answers 200 for an unknown address too, so a successful
      // response always gets the same neutral confirmation.
      setSentTo(value.email);
    },
    validators: {
      onSubmit: z.object({
        email: z.email("Invalid email address"),
      }),
    },
  });

  if (sentTo !== null) {
    return (
      <div role="status" {...stylex.props(controlStyles.form)}>
        <p {...stylex.props(controlStyles.notice)}>
          <strong {...stylex.props(controlStyles.noticeTitle)}>Check your email</strong>
          If an account exists for <strong>{sentTo}</strong>, we sent a link to reset your password.
          Check spam if it does not arrive within a minute.
        </p>
        <Button
          type="button"
          variant="outline"
          size="lg"
          style={controlStyles.submit}
          onClick={() => setSentTo(null)}
        >
          Try another email
        </Button>
      </div>
    );
  }

  return (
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

      <form.Subscribe>
        {(state) => (
          <Button
            type="submit"
            size="lg"
            style={controlStyles.submit}
            disabled={!state.canSubmit || state.isSubmitting}
          >
            {state.isSubmitting ? "Sending..." : "Send reset link"}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

import { useForm } from "@tanstack/react-form";
import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { v5Accent } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { controlStyles } from "@/components/auth-shell";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { authClient } from "@/lib/auth/auth-client";

const styles = stylex.create({
  actionLink: {
    color: v5Accent.acc,
    fontSize: typeScale.ui,
    fontWeight: 500,
    textAlign: "center",
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "3px",
  },
});

export function ResetPasswordForm({
  token,
  errorCode,
  redirect,
  onSuccess,
}: {
  token?: string;
  errorCode?: string;
  redirect?: string;
  onSuccess: () => void | Promise<void>;
}) {
  const form = useForm({
    defaultValues: {
      password: "",
      confirmPassword: "",
    },
    onSubmit: async ({ value }) => {
      if (!token) return;
      const result = await authClient.resetPassword({
        newPassword: value.password,
        token,
      });
      if (result?.error) {
        toast.error(authErrorMessage(result.error, "Could not reset password"));
        return;
      }
      toast.success("Password updated. You can sign in now.");
      await onSuccess();
    },
    validators: {
      onSubmit: z
        .object({
          password: z.string().min(8, "Password must be at least 8 characters"),
          confirmPassword: z.string().min(8, "Confirm your new password"),
        })
        .refine((data) => data.password === data.confirmPassword, {
          message: "Passwords do not match",
          path: ["confirmPassword"],
        }),
    },
  });

  if (errorCode || !token) {
    return (
      <div role="status" {...stylex.props(controlStyles.form)}>
        <p {...stylex.props(controlStyles.notice)}>
          <strong {...stylex.props(controlStyles.noticeTitle)}>
            This reset link is invalid or expired
          </strong>
          Request a new password reset link to choose a new password.
        </p>
        <Link
          to="/auth/forgot-password"
          search={redirect ? { redirect } : {}}
          {...stylex.props(styles.actionLink)}
        >
          Request a new reset link
        </Link>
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
      <form.Field name="password">
        {(field) => (
          <Field>
            <FieldLabel htmlFor={field.name}>New password</FieldLabel>
            <Input
              id={field.name}
              name={field.name}
              type="password"
              autoComplete="new-password"
              placeholder="At least 8 characters"
              style={controlStyles.input}
              value={field.state.value}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
            />
            <FieldError errors={field.state.meta.errors} />
          </Field>
        )}
      </form.Field>

      <form.Field name="confirmPassword">
        {(field) => (
          <Field>
            <FieldLabel htmlFor={field.name}>Confirm new password</FieldLabel>
            <Input
              id={field.name}
              name={field.name}
              type="password"
              autoComplete="new-password"
              placeholder="Repeat your new password"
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
            {state.isSubmitting ? "Updating..." : "Update password"}
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
}

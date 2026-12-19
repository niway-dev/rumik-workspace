import { useForm } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";
import { controlStyles } from "@/components/auth-shell";
import { CheckEmail } from "@/components/auth/check-email";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";
import { InviteOnlyNotice } from "@/components/auth/invite-only-notice";

export default function SignUpForm({ redirect }: { redirect?: string }) {
  const router = useRouter();
  const [sentTo, setSentTo] = useState<string | null>(null);

  const form = useForm({
    defaultValues: {
      email: "",
      password: "",
      name: "",
    },
    onSubmit: async ({ value }) => {
      await authClient.signUp.email(
        {
          email: value.email,
          password: value.password,
          name: value.name,
          callbackURL: safeRedirect(redirect) ?? "/",
        },
        {
          onSuccess: async () => {
            await router.invalidate();
            setSentTo(value.email);
            toast.success("Check your email for a verification link");
          },
          onError: (error) => {
            toast.error(authErrorMessage(error.error));
          },
        },
      );
    },
    validators: {
      onSubmit: z.object({
        name: z.string().min(2, "Name must be at least 2 characters"),
        email: z.email("Invalid email address"),
        password: z.string().min(8, "Password must be at least 8 characters"),
      }),
    },
  });

  if (sentTo !== null) {
    return <CheckEmail email={sentTo} redirect={redirect} onChangeEmail={() => setSentTo(null)} />;
  }

  return (
    <div {...stylex.props(controlStyles.form)}>
      <InviteOnlyNotice />
      <GoogleAuthButton redirect={redirect} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          form.handleSubmit();
        }}
        {...stylex.props(controlStyles.form)}
      >
        <form.Field name="name">
          {(field) => (
            <Field>
              <FieldLabel htmlFor={field.name}>Name</FieldLabel>
              <Input
                id={field.name}
                name={field.name}
                autoComplete="name"
                placeholder="Ada Lovelace"
                style={controlStyles.input}
                value={field.state.value}
                onBlur={field.handleBlur}
                onChange={(e) => field.handleChange(e.target.value)}
              />
              <FieldError errors={field.state.meta.errors} />
            </Field>
          )}
        </form.Field>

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
              <FieldLabel htmlFor={field.name}>Password</FieldLabel>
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

        <form.Subscribe>
          {(state) => (
            <Button
              type="submit"
              size="lg"
              style={controlStyles.submit}
              disabled={!state.canSubmit || state.isSubmitting}
            >
              {state.isSubmitting ? "Submitting..." : "Create account"}
            </Button>
          )}
        </form.Subscribe>
      </form>
    </div>
  );
}

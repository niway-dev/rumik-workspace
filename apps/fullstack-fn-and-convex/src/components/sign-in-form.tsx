import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Button, Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { sessionKeys } from "@/hooks/use-session";
import { env } from "@/env/client";
import { authClient } from "@/lib/auth/auth-client";
import { liftRetiredMarker } from "@/lib/sync/open-web-replica";
import { controlStyles } from "@/components/auth-shell";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";

export default function SignInForm({ redirect }: { redirect?: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const form = useForm({
    defaultValues: {
      email: "",
      password: "",
    },
    onSubmit: async ({ value }) => {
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
              <FieldLabel htmlFor={field.name}>Password</FieldLabel>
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

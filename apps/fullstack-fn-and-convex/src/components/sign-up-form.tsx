import { useForm } from "@tanstack/react-form";
import { Link, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { toast } from "sonner";
import z from "zod";
import { Field, FieldError, FieldLabel, Input } from "@rumik/web-ui";
import { radii } from "@rumik/tokens/radii.stylex";
import { fieldText, typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { AuthScreenFrame } from "@rumik/web-ui";
import { authClient } from "@/lib/auth/auth-client";
import { safeRedirect } from "@/lib/redirect";
import { CheckEmail } from "@/components/auth/check-email";
import { authErrorMessage } from "@/lib/auth/auth-errors";
import { trackEvent } from "@/lib/telemetry";
import { GoogleAuthButton } from "@/components/auth/google-auth-button";
import { InviteOnlyNotice } from "@/components/auth/invite-only-notice";
import { PublicThemeFrame } from "@/components/auth/public-theme-frame";
import { useCloudIdentity } from "@/components/auth/use-deployment-identity";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.dialog,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "18px",
    maxWidth: "520px",
    padding: "28px",
    width: "100%",
  },
  headerStack: { display: "flex", flexDirection: "column", gap: "6px" },
  heading: {
    color: v5.ink,
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.25,
    margin: 0,
  },
  note: { color: v5.ink2, fontSize: typeScale.ui, lineHeight: 1.55, margin: 0 },
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  field: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  label: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
  input: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: { default: typeScale.ui, "@media (pointer: coarse)": fieldText.touch },
    height: "38px",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingInline: "12px",
    width: "100%",
    "::placeholder": { color: v5.ink3, opacity: 1 },
  },
  submit: {
    alignItems: "center",
    backgroundColor: { default: v5.cta, ":hover": v5.cta, ":disabled": v5.cta },
    borderStyle: "none",
    borderWidth: 0,
    borderRadius: radii.control,
    color: v5.ctaInk,
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 600,
    height: "38px",
    justifyContent: "center",
    opacity: { default: 1, ":hover": 0.9, ":disabled": 0.55 },
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingInline: "14px",
    width: "100%",
  },
  footer: {
    color: v5.ink2,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
    textAlign: "center",
  },
  footerLink: {
    color: { default: v5.ink2, ":hover": v5.ink },
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
});

export default function SignUpForm({ redirect }: { redirect?: string }) {
  const router = useRouter();
  const { isLoading: identityLoading } = useCloudIdentity();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const headingId = useId();

  const form = useForm({
    defaultValues: {
      email: "",
      password: "",
      name: "",
    },
    onSubmit: async ({ value }) => {
      if (identityLoading) return;
      await authClient.signUp.email(
        {
          email: value.email,
          password: value.password,
          name: value.name,
          callbackURL: safeRedirect(redirect) ?? "/",
        },
        {
          onSuccess: async () => {
            trackEvent("sign_up_completed");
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

  return (
    <PublicThemeFrame>
      <AuthScreenFrame>
        <section {...stylex.props(styles.card)} aria-labelledby={headingId}>
          <div {...stylex.props(styles.headerStack)}>
            <h2 id={headingId} {...stylex.props(styles.heading)}>
              {sentTo === null ? "Create your account" : "Check your email"}
            </h2>
            <p {...stylex.props(styles.note)}>
              {sentTo === null
                ? "Start a new workspace or accept a team invitation."
                : "Confirm your address to finish creating your account."}
            </p>
          </div>
          {sentTo !== null ? (
            <CheckEmail email={sentTo} redirect={redirect} onChangeEmail={() => setSentTo(null)} />
          ) : (
            <>
              <InviteOnlyNotice />
              <GoogleAuthButton redirect={redirect} />
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (identityLoading) return;
                  form.handleSubmit();
                }}
                {...stylex.props(styles.form)}
              >
                <form.Field name="name">
                  {(field) => (
                    <Field>
                      <FieldLabel htmlFor={field.name} style={styles.label}>
                        Name
                      </FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        autoComplete="name"
                        placeholder="Ada Lovelace"
                        style={styles.input}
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
                      <FieldLabel htmlFor={field.name} style={styles.label}>
                        Email
                      </FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        type="email"
                        autoComplete="email"
                        placeholder="you@company.com"
                        style={styles.input}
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
                      <FieldLabel htmlFor={field.name} style={styles.label}>
                        Password
                      </FieldLabel>
                      <Input
                        id={field.name}
                        name={field.name}
                        type="password"
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        style={styles.input}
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
                    <button
                      type="submit"
                      {...stylex.props(styles.submit)}
                      disabled={identityLoading || !state.canSubmit || state.isSubmitting}
                    >
                      {state.isSubmitting ? "Submitting..." : "Create account"}
                    </button>
                  )}
                </form.Subscribe>
              </form>
            </>
          )}
          {sentTo === null ? (
            <p {...stylex.props(styles.footer)}>
              Already have an account?{" "}
              <Link
                to="/auth/login"
                {...(redirect === undefined ? {} : { search: { redirect } })}
                {...stylex.props(styles.footerLink)}
              >
                Sign In
              </Link>
            </p>
          ) : null}
        </section>
      </AuthScreenFrame>
    </PublicThemeFrame>
  );
}

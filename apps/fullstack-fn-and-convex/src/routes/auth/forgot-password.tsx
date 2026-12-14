import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { safeRedirect } from "@/lib/redirect";

export const Route = createFileRoute("/auth/forgot-password")({
  head: () => ({
    meta: [{ title: "Reset Password — Rumik" }],
  }),
  component: ForgotPasswordPage,
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const redirectTo = safeRedirect(search.redirect);
    return redirectTo === undefined ? {} : { redirect: redirectTo };
  },
  beforeLoad: async ({ context, search }) => {
    if (context.isAuthenticated) {
      throw redirect({ href: search.redirect ?? "/" });
    }
  },
});

function ForgotPasswordPage() {
  const { redirect: redirectTo } = Route.useSearch();

  return (
    <AuthShell
      eyebrow="Password recovery"
      title="Reset your password"
      subtitle="Enter your email address and we will send a link to choose a new password."
      footerPrompt="Remembered your password?"
      footerLinkLabel="Sign In"
      footerTo="/auth/login"
      redirect={redirectTo}
    >
      <ForgotPasswordForm redirect={redirectTo} />
    </AuthShell>
  );
}

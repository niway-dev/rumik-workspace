import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { parseResetPasswordSearch } from "@/lib/auth/reset-search";

export const Route = createFileRoute("/auth/reset-password")({
  head: () => ({
    meta: [{ title: "Choose New Password — Rumik" }],
  }),
  component: ResetPasswordPage,
  validateSearch: parseResetPasswordSearch,
});

function ResetPasswordPage() {
  const { token, error, redirect: redirectTo } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <AuthShell
      eyebrow="Password recovery"
      title="Choose a new password"
      subtitle="Set a new password for your Rumik account."
      footerPrompt="Back to your account?"
      footerLinkLabel="Sign In"
      footerTo="/auth/login"
      redirect={redirectTo}
    >
      <ResetPasswordForm
        token={token}
        errorCode={error}
        redirect={redirectTo}
        onSuccess={() =>
          navigate({
            to: "/auth/login",
            search: redirectTo ? { redirect: redirectTo } : {},
            replace: true,
          })
        }
      />
    </AuthShell>
  );
}

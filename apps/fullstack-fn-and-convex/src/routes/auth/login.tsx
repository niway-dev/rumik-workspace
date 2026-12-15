import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import SignInForm from "@/components/sign-in-form";
import { parseOAuthErrorCode } from "@/lib/auth/auth-errors";
import { safeRedirect } from "@/lib/redirect";

function LoginPage() {
  const { redirect: redirectTo, error } = Route.useSearch();

  return (
    <AuthShell
      eyebrow="Workspace access"
      title="Welcome back"
      subtitle="Sign in to your local-first workspace."
      footerPrompt="Need an account?"
      footerLinkLabel="Create one"
      footerTo="/auth/signup"
      redirect={redirectTo}
    >
      <SignInForm redirect={redirectTo} oauthError={error} />
    </AuthShell>
  );
}

export const Route = createFileRoute("/auth/login")({
  head: () => ({
    meta: [{ title: "Sign In — Rumik" }],
  }),
  component: LoginPage,
  // An optional key: links to these pages need no `search` when there is nothing to carry.
  validateSearch: (search: Record<string, unknown>): { redirect?: string; error?: string } => {
    const redirect = safeRedirect(search.redirect);
    const error = parseOAuthErrorCode(search.error);
    return {
      ...(redirect === undefined ? {} : { redirect }),
      ...(error === undefined ? {} : { error }),
    };
  },
  beforeLoad: async ({ context, search }) => {
    if (context.isAuthenticated) {
      throw redirect({ href: search.redirect ?? "/" });
    }
  },
});

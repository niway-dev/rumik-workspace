import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import SignInForm from "@/components/sign-in-form";
import { safeRedirect } from "@/lib/redirect";

function LoginPage() {
  const { redirect: redirectTo } = Route.useSearch();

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
      <SignInForm redirect={redirectTo} />
    </AuthShell>
  );
}

export const Route = createFileRoute("/auth/login")({
  head: () => ({
    meta: [{ title: "Sign In — Rumik" }],
  }),
  component: LoginPage,
  // An optional key: links to these pages need no `search` when there is nothing to carry.
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const redirect = safeRedirect(search.redirect);
    return redirect === undefined ? {} : { redirect };
  },
  beforeLoad: async ({ context, search }) => {
    if (context.isAuthenticated) {
      throw redirect({ href: search.redirect ?? "/" });
    }
  },
});

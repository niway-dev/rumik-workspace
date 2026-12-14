import { createFileRoute, redirect } from "@tanstack/react-router";
import { AuthShell } from "@/components/auth/auth-shell";
import SignUpForm from "@/components/sign-up-form";
import { safeRedirect } from "@/lib/redirect";

export const Route = createFileRoute("/auth/signup")({
  head: () => ({
    meta: [{ title: "Create Account — Rumik" }],
  }),
  component: SignUpPage,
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

function SignUpPage() {
  const { redirect: redirectTo } = Route.useSearch();

  return (
    <AuthShell
      eyebrow="Get started"
      title="Create your account"
      subtitle="Start a new workspace or accept a team invitation."
      footerPrompt="Already have an account?"
      footerLinkLabel="Sign In"
      footerTo="/auth/login"
      redirect={redirectTo}
    >
      <SignUpForm redirect={redirectTo} />
    </AuthShell>
  );
}

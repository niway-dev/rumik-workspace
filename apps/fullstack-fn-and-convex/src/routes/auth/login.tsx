import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";

import { AuthShell, authLinkStyles } from "@/components/auth-shell";
import { safeRedirect } from "@/lib/redirect";

import SignInForm from "@/components/sign-in-form";

function LoginPage() {
  const { redirect: redirectTo } = Route.useSearch();

  return (
    <AuthShell
      title="Welcome back"
      description="Sign in to your workspace."
      footer={
        <>
          Need an account?{" "}
          <Link
            to="/auth/signup"
            search={{ redirect: redirectTo }}
            {...stylex.props(authLinkStyles.link)}
          >
            Create one
          </Link>
        </>
      }
    >
      <SignInForm />
    </AuthShell>
  );
}

export const Route = createFileRoute("/auth/login")({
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

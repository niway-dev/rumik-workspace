import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";

import { AuthShell, authLinkStyles } from "@/components/auth-shell";
import { safeRedirect } from "@/lib/redirect";

import SignUpForm from "@/components/sign-up-form";

export const Route = createFileRoute("/auth/signup")({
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
      title="Create your account"
      description="Start a workspace or join one you were invited to."
      footer={
        <>
          Already have an account?{" "}
          <Link
            to="/auth/login"
            search={{ redirect: redirectTo }}
            {...stylex.props(authLinkStyles.link)}
          >
            Sign in
          </Link>
        </>
      }
    >
      <SignUpForm redirect={redirectTo} />
    </AuthShell>
  );
}

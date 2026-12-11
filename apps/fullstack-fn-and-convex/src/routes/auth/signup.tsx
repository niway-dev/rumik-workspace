import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@rumik/web-ui";
import { tokens } from "@rumik/tokens/tokens.stylex";

import { safeRedirect } from "@/lib/redirect";

import SignUpForm from "@/components/sign-up-form";

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    paddingInline: tokens.space4,
    paddingBlock: tokens.space10,
  },
  card: {
    width: "100%",
    maxWidth: "400px",
  },
  footer: {
    marginTop: tokens.space4,
    fontSize: tokens.fontSizeBodySm,
    color: "var(--muted-foreground)",
  },
  link: {
    color: "var(--primary)",
    textDecoration: "none",
    ":hover": { textDecoration: "underline" },
  },
});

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
    <main {...stylex.props(styles.page)}>
      <Card style={styles.card}>
        <CardHeader>
          <CardTitle>Create your account</CardTitle>
          <CardDescription>Create an account to start or join a workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          <SignUpForm redirect={redirectTo} />
        </CardContent>
      </Card>
      <p {...stylex.props(styles.footer)}>
        Already have an account?{" "}
        <Link to="/auth/login" search={{ redirect: redirectTo }} {...stylex.props(styles.link)}>
          Sign In
        </Link>
      </p>
    </main>
  );
}

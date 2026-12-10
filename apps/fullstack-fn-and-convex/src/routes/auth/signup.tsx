import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@rumik/web-ui";
import { tokens } from "@rumik/tokens/tokens.stylex";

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
  beforeLoad: async (ctx) => {
    const { isAuthenticated } = ctx.context;
    if (isAuthenticated) {
      throw redirect({ to: "/" });
    }
  },
});

function SignUpPage() {
  return (
    <main {...stylex.props(styles.page)}>
      <Card style={styles.card}>
        <CardHeader>
          <CardTitle>Create your account</CardTitle>
          <CardDescription>Create an account to start or join a workspace.</CardDescription>
        </CardHeader>
        <CardContent>
          <SignUpForm />
        </CardContent>
      </Card>
      <p {...stylex.props(styles.footer)}>
        Already have an account?{" "}
        <Link to="/auth/login" {...stylex.props(styles.link)}>
          Sign In
        </Link>
      </p>
    </main>
  );
}

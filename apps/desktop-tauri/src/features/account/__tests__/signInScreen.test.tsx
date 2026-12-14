import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SignInScreen } from "../sign-in-screen";

function setup(result: { data: unknown; error: { code?: string; message?: string } | null }) {
  const signIn = { email: vi.fn(async () => result) };
  const onSignedIn = vi.fn();
  render(
    <SignInScreen authClient={{ signIn }} webUrl="https://web.example" onSignedIn={onSignedIn} />,
  );
  return { signIn, onSignedIn };
}

async function submit() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Email"), "a@x.io");
  await user.type(screen.getByLabelText("Password"), "hunter2");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("sign-in screen", () => {
  it("signs in with the typed email and password", async () => {
    const { signIn, onSignedIn } = setup({ data: {}, error: null });
    await submit();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(signIn.email).toHaveBeenCalledWith({ email: "a@x.io", password: "hunter2" });
  });

  it("maps INVALID_EMAIL_OR_PASSWORD to a plain sentence", async () => {
    const { onSignedIn } = setup({ data: null, error: { code: "INVALID_EMAIL_OR_PASSWORD" } });
    await submit();
    expect(await screen.findByText("Wrong email or password.")).toBeInTheDocument();
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it("maps EMAIL_NOT_VERIFIED to a plain sentence", async () => {
    setup({ data: null, error: { code: "EMAIL_NOT_VERIFIED" } });
    await submit();
    expect(
      await screen.findByText("Verify your email first. We sent you a link."),
    ).toBeInTheDocument();
  });

  it("shows the server message for any other error, and a fallback without one", async () => {
    setup({ data: null, error: { code: "TOO_MANY", message: "Try again in a minute" } });
    await submit();
    expect(await screen.findByText("Try again in a minute")).toBeInTheDocument();
  });

  it("falls back to a generic message", async () => {
    setup({ data: null, error: {} });
    await submit();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });

  it("shows the sign-up URL as text with a Copy button", async () => {
    // `userEvent.setup()` installs its own clipboard, so spy after it.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    setup({ data: {}, error: null });
    expect(screen.getByText("https://web.example/auth/signup")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("https://web.example/auth/signup");
  });
});

describe("sign-in screen: Continue with Google", () => {
  const emailOnly = { email: vi.fn(async () => ({ data: {}, error: null })) };

  it("is hidden when the app cannot start a browser sign-in", () => {
    render(
      <SignInScreen
        authClient={{ signIn: emailOnly }}
        webUrl="https://web.example"
        onSignedIn={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Continue with Google" })).not.toBeInTheDocument();
  });

  it("unseals writes, then starts the browser flow, and tells the member to finish there", async () => {
    const calls: string[] = [];
    const onBeforeSignIn = vi.fn(() => void calls.push("before"));
    const onGoogleSignIn = vi.fn(async () => void calls.push("google"));
    const onSignedIn = vi.fn();
    const user = userEvent.setup();
    render(
      <SignInScreen
        authClient={{ signIn: emailOnly }}
        webUrl="https://web.example"
        onSignedIn={onSignedIn}
        onBeforeSignIn={onBeforeSignIn}
        onGoogleSignIn={onGoogleSignIn}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(calls).toEqual(["before", "google"]);
    expect(await screen.findByText(/Finish signing in in your browser/)).toBeInTheDocument();
    // The browser flow finishes through the deep link, not through this form.
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(emailOnly.email).not.toHaveBeenCalled();
  });

  it("shows why the browser could not be started", async () => {
    const user = userEvent.setup();
    render(
      <SignInScreen
        authClient={{ signIn: emailOnly }}
        webUrl="https://web.example"
        onSignedIn={vi.fn()}
        onGoogleSignIn={async () => {
          throw new Error("Google is not enabled on this server");
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google is not enabled on this server",
    );
  });

  it("keeps the email form working next to the Google button", async () => {
    const onSignedIn = vi.fn();
    const user = userEvent.setup();
    render(
      <SignInScreen
        authClient={{ signIn: emailOnly }}
        webUrl="https://web.example"
        onSignedIn={onSignedIn}
        onGoogleSignIn={async () => {}}
      />,
    );
    await user.type(screen.getByLabelText("Email"), "a@x.io");
    await user.type(screen.getByLabelText("Password"), "hunter2");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(emailOnly.email).toHaveBeenCalledWith({ email: "a@x.io", password: "hunter2" });
  });

  it("hides the sign-up hint for a server with no web app", () => {
    render(<SignInScreen authClient={{ signIn: emailOnly }} webUrl="" onSignedIn={vi.fn()} />);
    expect(screen.queryByText(/Create an account on the web/)).not.toBeInTheDocument();
  });
});

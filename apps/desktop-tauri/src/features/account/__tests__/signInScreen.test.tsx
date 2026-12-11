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

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ServersContext, type ServersApi } from "@/features/servers/servers-context";
import { openExternalUrl } from "@/lib/open-external-url";
import { SignInScreen } from "../sign-in-screen";

vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

function setup(result: {
  data: unknown;
  error: { code?: string; status?: number; message?: string } | null;
}) {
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

  it.each([
    [{ status: 429 }, "Too many attempts. Wait a minute and try again."],
    [{ status: 503 }, "The server had a problem. Try again in a moment."],
    [
      { message: "Failed to fetch" },
      "Can't reach the server. Check your connection and try again.",
    ],
  ])("explains %o in plain words", async (error, sentence) => {
    setup({ data: null, error });
    await submit();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it("explains a network failure that makes the client throw instead of returning an error", async () => {
    const signIn = {
      email: vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    };
    render(<SignInScreen authClient={{ signIn }} webUrl="" onSignedIn={vi.fn()} />);
    await submit();
    expect(
      await screen.findByText("Can't reach the server. Check your connection and try again."),
    ).toBeInTheDocument();
  });

  it("falls back to a generic message", async () => {
    setup({ data: null, error: {} });
    await submit();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });

  it("offers a Create an account link, not the raw address", () => {
    setup({ data: {}, error: null });
    expect(screen.getByRole("button", { name: "Create an account" })).toBeInTheDocument();
    expect(screen.queryByText("https://web.example/auth/signup")).not.toBeInTheDocument();
  });

  it("opens the sign-up page in the browser", async () => {
    const user = userEvent.setup();
    setup({ data: {}, error: null });
    await user.click(screen.getByRole("button", { name: "Create an account" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://web.example/auth/signup");
  });

  it("copies the sign-up link from the small icon button", async () => {
    // `userEvent.setup()` installs its own clipboard, so spy after it.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    setup({ data: {}, error: null });
    await user.click(screen.getByRole("button", { name: "Copy sign-up link" }));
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

  it("offers a copy button for the sign-in link once the browser is open, for another browser profile", async () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=abc";
    // `userEvent.setup()` installs its own clipboard, so spy after it.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    render(
      <SignInScreen
        authClient={{ signIn: emailOnly }}
        webUrl="https://web.example"
        onSignedIn={vi.fn()}
        onGoogleSignIn={async () => url}
      />,
    );
    expect(screen.queryByRole("button", { name: "Copy sign-in link" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));

    expect(
      await screen.findByText("Wrong browser profile? Paste this link into the right one."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy sign-in link" }));
    expect(writeText).toHaveBeenCalledWith(url);
  });

  it("replaces the finish-in-your-browser hint with the reason when the browser reports a failure", async () => {
    const emailOnly2 = { email: vi.fn(async () => ({ data: {}, error: null })) };
    const clearGoogleFailure = vi.fn();
    const api = (failure: ServersApi["googleFailure"]) =>
      ({
        activeServerId: "personal",
        googleFailure: failure,
        clearGoogleFailure,
      }) as unknown as ServersApi;
    const screenFor = (failure: ServersApi["googleFailure"]) => (
      <ServersContext.Provider value={api(failure)}>
        <SignInScreen
          authClient={{ signIn: emailOnly2 }}
          webUrl="https://web.example"
          onSignedIn={vi.fn()}
          onGoogleSignIn={async () => {}}
        />
      </ServersContext.Provider>
    );
    const user = userEvent.setup();
    const view = render(screenFor(null));
    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    expect(await screen.findByText(/Finish signing in in your browser/)).toBeInTheDocument();
    expect(clearGoogleFailure).toHaveBeenCalledTimes(1);

    view.rerender(
      screenFor({
        id: 1,
        profileId: "personal",
        title: "This email already has an account",
        body: "Sign in with that password.",
      }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("This email already has an account");
    expect(screen.queryByText(/Finish signing in in your browser/)).not.toBeInTheDocument();
  });

  it("finishes the sign-in from a pasted link once the browser is open, for a build the browser cannot open", async () => {
    const completeSignInFromLink = vi.fn(async (_raw: string) => {});
    const api = {
      activeServerId: "personal",
      googleFailure: null,
      clearGoogleFailure: vi.fn(),
      completeSignInFromLink,
    } as unknown as ServersApi;
    const user = userEvent.setup();
    render(
      <ServersContext.Provider value={api}>
        <SignInScreen
          authClient={{ signIn: emailOnly }}
          webUrl="https://web.example"
          onSignedIn={vi.fn()}
          onGoogleSignIn={async () => {}}
        />
      </ServersContext.Provider>,
    );
    expect(
      screen.queryByRole("form", { name: "Finish with a pasted link" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Continue with Google" }));
    const form = await screen.findByRole("form", { name: "Finish with a pasted link" });
    const finish = within(form).getByRole("button", { name: "Finish sign-in" });
    expect(finish).toBeDisabled();

    const link = "rumik://auth/callback?profile=personal&state=s&ott=o";
    await user.type(within(form).getByRole("textbox", { name: /Rumik did not open/ }), link);
    await user.click(finish);

    expect(completeSignInFromLink).toHaveBeenCalledWith(link);
    await waitFor(() =>
      expect(within(form).getByRole("textbox", { name: /Rumik did not open/ })).toHaveValue(""),
    );
  });

  it("does not show a failure that belongs to another server", () => {
    const api = {
      activeServerId: "company1",
      googleFailure: { id: 1, profileId: "personal", title: "Wrong server", body: "x" },
      clearGoogleFailure: vi.fn(),
    } as unknown as ServersApi;
    render(
      <ServersContext.Provider value={api}>
        <SignInScreen
          authClient={{ signIn: emailOnly }}
          webUrl="https://web.example"
          onSignedIn={vi.fn()}
          onGoogleSignIn={async () => {}}
        />
      </ServersContext.Provider>,
    );
    expect(screen.queryByText("Wrong server")).not.toBeInTheDocument();
  });
});

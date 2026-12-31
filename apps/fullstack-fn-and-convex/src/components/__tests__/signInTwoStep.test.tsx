import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SignInForm from "@/components/sign-in-form";

const mocks = vi.hoisted(() => ({
  signInEmail: vi.fn(),
  verifyTotp: vi.fn(),
  verifyBackupCode: vi.fn(),
  toastSuccess: vi.fn(),
  invalidateQueries: vi.fn(),
  routerInvalidate: vi.fn(),
  liftRetiredMarker: vi.fn(),
  readTwoFactor: vi.fn(),
}));

vi.mock("@/lib/auth/auth-client", () => ({
  authClient: {
    signIn: { email: mocks.signInEmail, social: vi.fn() },
    get twoFactor() {
      mocks.readTwoFactor();
      return { verifyTotp: mocks.verifyTotp, verifyBackupCode: mocks.verifyBackupCode };
    },
  },
}));
vi.mock("@/components/auth/use-deployment-identity", () => ({
  useCloudIdentity: () => ({
    identity: {
      name: "Rumik",
      logoUrl: null,
      mode: "cloud",
      authMethods: ["password"],
      signup: "open",
    },
    deploymentOrigin: "https://placeholder.convex.site",
    host: "placeholder.convex.site",
    displayMode: "cloud",
    isLoading: false,
  }),
}));
vi.mock("@/hooks/use-resend-verification", () => ({
  formatCountdown: (n: number) => String(n),
  useResendVerification: () => ({
    remaining: 0,
    counting: false,
    resending: false,
    resend: vi.fn(),
  }),
}));
vi.mock("@/lib/sync/open-web-replica", () => ({ liftRetiredMarker: mocks.liftRetiredMarker }));
vi.mock("@/env/client", () => ({ env: { VITE_CONVEX_URL: "https://x.convex.cloud" } }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: vi.fn() } }));
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return { ...actual, useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }) };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ invalidate: mocks.routerInvalidate }),
}));

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.signInEmail.mockImplementation(async (_input, options) => {
    await options.onSuccess({ data: { twoFactorRedirect: true } });
  });
  const verified = { data: { token: "t", user: { id: "u1" } }, error: null };
  mocks.verifyTotp.mockResolvedValue(verified);
  mocks.verifyBackupCode.mockResolvedValue(verified);
});

async function reachCodeStep() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SignInForm />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
  await user.type(screen.getByLabelText("Password"), "correct horse");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Two-step sign-in" });
  return user;
}

function expectSignedIn() {
  expect(mocks.liftRetiredMarker).toHaveBeenCalledWith("https://x.convex.cloud", "u1");
  expect(mocks.invalidateQueries).toHaveBeenCalledTimes(1);
  expect(mocks.routerInvalidate).toHaveBeenCalledTimes(1);
  expect(mocks.toastSuccess).toHaveBeenCalledWith("Sign in successful");
}

describe("web sign-in with two-step sign-in", () => {
  it("asks for the code, and is signed in only after it", async () => {
    const user = await reachCodeStep();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.routerInvalidate).not.toHaveBeenCalled();
    await expectNoAxeViolations(document.body);

    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    expect(mocks.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    await waitFor(expectSignedIn);
  });

  it("takes a recovery code", async () => {
    const user = await reachCodeStep();
    await user.click(screen.getByRole("button", { name: "Use a recovery code" }));
    await user.type(screen.getByLabelText("Recovery code"), "abcde-12345");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    expect(mocks.verifyBackupCode).toHaveBeenCalledWith({ code: "abcde-12345" });
    await waitFor(expectSignedIn);
  });

  it("says the code was accepted when finishing fails, and finishes on a retry", async () => {
    mocks.liftRetiredMarker.mockRejectedValueOnce(new Error("boom"));
    const user = await reachCodeStep();
    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your code was accepted, but signing in did not finish.",
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledWith("Sign in successful"));
  });

  it("goes back to the email form", async () => {
    const user = await reachCodeStep();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_CODE", "That code is not right. Check your authenticator app and try again."],
    ["INVALID_TWO_FACTOR_COOKIE", "This sign-in attempt expired. Sign in again."],
    ["TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "Too many wrong codes. Sign in again."],
    ["ACCOUNT_TEMPORARILY_LOCKED", "Too many wrong codes. This account is locked for 15 minutes."],
  ])("shows %s", async (code, sentence) => {
    mocks.verifyTotp.mockResolvedValue({ data: null, error: { code } });
    const user = await reachCodeStep();
    await user.type(screen.getByLabelText("Code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("reads the auth client's two-step calls only when a code is sent", async () => {
    await reachCodeStep();
    expect(mocks.readTwoFactor).not.toHaveBeenCalled();
  });
});

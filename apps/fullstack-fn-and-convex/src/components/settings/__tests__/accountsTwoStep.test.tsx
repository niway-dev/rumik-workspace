import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountsPage } from "@/components/settings/accounts-page";

const mocks = vi.hoisted(() => ({
  user: { twoFactorEnabled: false },
  sessionLoading: false,
  listAccounts: vi.fn(),
  enable: vi.fn(),
  verifyTotp: vi.fn(),
  disable: vi.fn(),
  generateBackupCodes: vi.fn(),
  setMyUsername: vi.fn(),
}));

vi.mock("@/lib/auth/auth-client", () => {
  const twoFactor = {
    enable: mocks.enable,
    verifyTotp: mocks.verifyTotp,
    disable: mocks.disable,
    generateBackupCodes: mocks.generateBackupCodes,
  };
  return {
    authClient: {
      useSession: () =>
        mocks.sessionLoading
          ? { data: null, isPending: true }
          : { data: { user: mocks.user }, isPending: false },
      listAccounts: mocks.listAccounts,
      twoFactor,
    },
  };
});
vi.mock("convex/react", () => ({ useMutation: () => mocks.setMyUsername }));
vi.mock("@rumik/sync-react", () => ({
  useMyUsername: () => ({ ready: true, username: "ada", suggested: "ada.lovelace" }),
}));
vi.mock("@/components/github/github-account-card", () => ({ GitHubAccountCard: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ hash: "", state: { __TSR_key: "k" } }),
}));

beforeEach(() => {
  for (const value of Object.values(mocks)) {
    if (typeof value === "function") value.mockReset();
  }
  mocks.user = { twoFactorEnabled: false };
  mocks.sessionLoading = false;
  mocks.listAccounts.mockResolvedValue({ data: [{ providerId: "credential" }], error: null });
  mocks.enable.mockResolvedValue({
    data: {
      totpURI: "otpauth://totp/Rumik:ada@example.com?secret=ABCDEFGHIJKLMNOP&issuer=Rumik",
      backupCodes: ["aaaaa-11111", "bbbbb-22222"],
    },
    error: null,
  });
  mocks.verifyTotp.mockResolvedValue({ data: {}, error: null });
  mocks.disable.mockResolvedValue({ data: {}, error: null });
  mocks.generateBackupCodes.mockResolvedValue({
    data: { backupCodes: ["ccccc-33333"] },
    error: null,
  });
});

const renderPage = () => render(<AccountsPage slug="acme" workspaceId="w1" />);

async function givePassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Password"), "correct horse");
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

describe("web Accounts page: username", () => {
  it("saves it for this workspace, and says under the field when it is taken", async () => {
    const user = userEvent.setup();
    mocks.setMyUsername.mockRejectedValueOnce(
      new ConvexError({ code: "CONFLICT", field: "username", message: "taken" }),
    );
    renderPage();
    const field = screen.getByRole("textbox", { name: "Username" });
    await user.type(field, ".l{Enter}");
    expect(mocks.setMyUsername).toHaveBeenCalledWith({ workspaceId: "w1", username: "ada.l" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That username is already taken in this workspace.",
    );
  });
});

describe("web Accounts page: two-step sign-in", () => {
  it("offers nothing until the session has loaded", async () => {
    mocks.sessionLoading = true;
    renderPage();
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("turns it on: password, QR code and key, a code, then the recovery codes", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    expect(mocks.enable).toHaveBeenCalledWith({ password: "correct horse" });

    expect(
      screen.getByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeInTheDocument();
    expect(screen.getByText("ABCD EFGH IJKL MNOP")).toBeInTheDocument();
    await expectNoAxeViolations(document.body);

    await user.type(screen.getByLabelText("Code from the app"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(mocks.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    expect(screen.getByText("aaaaa-11111")).toBeInTheDocument();
    expect(screen.getByText("bbbbb-22222")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "I saved them" }));
    expect(screen.queryByText("aaaaa-11111")).toBeNull();
  });

  it("keeps the enrolment step on a wrong code", async () => {
    mocks.verifyTotp.mockResolvedValue({ data: null, error: { code: "INVALID_CODE" } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    await user.type(screen.getByLabelText("Code from the app"), "000000");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/that code is not right/i);
    expect(screen.queryByText("aaaaa-11111")).toBeNull();
  });

  it("turns it off and replaces the recovery codes, each with the password", async () => {
    mocks.user = { twoFactorEnabled: true };
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "New recovery codes" }));
    await givePassword(user);
    expect(mocks.generateBackupCodes).toHaveBeenCalledWith({ password: "correct horse" });
    expect(screen.getByText("ccccc-33333")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I saved them" }));

    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await givePassword(user);
    expect(mocks.disable).toHaveBeenCalledWith({ password: "correct horse" });
  });

  it("says a wrong password is wrong", async () => {
    mocks.enable.mockResolvedValue({ data: null, error: { code: "INVALID_PASSWORD" } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    expect(screen.getByRole("alert")).toHaveTextContent("Wrong password.");
  });

  it("explains why an account that signs in with Google only is not offered it", async () => {
    mocks.listAccounts.mockResolvedValue({ data: [{ providerId: "google" }], error: null });
    renderPage();
    expect(await screen.findByText(/you sign in with google/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    await expectNoAxeViolations(document.body);
  });
});

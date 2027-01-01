import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { visibleSettings, findSettingsPage } from "@rumik/web-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openExternalUrl } from "@/lib/open-external-url";
import { TwoStepAccountContext } from "@/features/account/account-actions";
import { fakeTwoStepClient } from "@/features/account/__tests__/harness";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { AccountsSettings } from "./accounts";
import { WebActions } from "./web-actions";

const state = vi.hoisted(() => ({
  github: { ready: true, login: "ada" as string | null },
  username: { ready: true, username: "ada" as string | null, suggested: "ada.lovelace" },
  mutation: vi.fn(),
}));

vi.mock("@rumik/sync-react", () => ({
  useGitHubAccount: () => state.github,
  useMyUsername: () => state.username,
  useSyncStatus: () => ({ state: "idle" }),
}));
vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => ({ mutation: state.mutation }),
}));
vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

const page = findSettingsPage(
  visibleSettings({ app: "desktop", signedIn: true, role: "member", teams: [] }),
  { page: "accounts" },
)!.page;

describe("Connected accounts page", () => {
  beforeEach(() => {
    installFakeApi();
    state.github = { ready: true, login: "ada" };
    state.mutation.mockReset().mockResolvedValue(null);
  });

  it("saves a new username, and says under the field when it is taken", async () => {
    const user = userEvent.setup();
    renderWithProviders(<AccountsSettings page={page} workspaceId="ws-1" />);
    const field = screen.getByRole("textbox", { name: "Username" });
    expect(field).toHaveValue("ada");

    await user.clear(field);
    await user.type(field, "@Ada.L{Enter}");
    expect(state.mutation.mock.calls[0]?.[1]).toEqual({ workspaceId: "ws-1", username: "ada.l" });

    state.mutation.mockRejectedValue(
      new ConvexError({ code: "CONFLICT", field: "username", message: "taken" }),
    );
    await user.type(field, "x{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That username is already taken in this workspace.",
    );
  });

  it("shows the synced login and opens the web page that manages it", async () => {
    const user = userEvent.setup();
    const url = "https://web.example/w/acme/preferences";
    renderWithProviders(<AccountsSettings page={page} workspaceId="ws-1" url={url} />);

    expect(screen.getByText("Connected as @ada")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open GitHub on the web" }));
    expect(openExternalUrl).toHaveBeenCalledWith(url);
  });

  it("says when no account is connected, and waits for the replica before saying so", () => {
    state.github = { ready: true, login: null };
    const { unmount } = renderWithProviders(<AccountsSettings page={page} workspaceId="ws-1" />);
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    // No web app: the way there is shown, and cannot be taken.
    expect(screen.getByRole("button", { name: "Open GitHub on the web" })).toBeDisabled();
    unmount();

    state.github = { ready: false, login: null };
    renderWithProviders(<AccountsSettings page={page} workspaceId="ws-1" />);
    expect(screen.queryByText("Not connected")).not.toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("says the link was copied, naming the row, and then offers to copy again", async () => {
    const user = userEvent.setup();
    renderWithProviders(<WebActions url="https://web.example/agents" name="Agents" copy />);

    await user.click(screen.getByRole("button", { name: "Copy the link to Agents" }));
    expect(
      await screen.findByRole("button", { name: "Copied the link to Agents" }),
    ).toHaveTextContent("Copied");
    expect(
      await screen.findByRole("button", { name: "Copy the link to Agents" }, { timeout: 4000 }),
    ).toHaveTextContent("Copy link");
  });

  const account = (
    providers: string[],
    enabled: boolean | null,
    twoFactor = fakeTwoStepClient(),
  ) => ({
    enabled,
    client: {
      listAccounts: async () => ({
        data: providers.map((providerId) => ({ providerId })),
        error: null,
      }),
      twoFactor,
    },
  });

  const renderTwoStep = (enabled: boolean, twoFactor: ReturnType<typeof fakeTwoStepClient>) =>
    renderWithProviders(
      <TwoStepAccountContext.Provider value={account(["credential"], enabled, twoFactor)}>
        <AccountsSettings page={page} workspaceId="ws-1" />
      </TwoStepAccountContext.Provider>,
    );

  async function givePassword(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText("Password"), "correct horse");
    await user.click(screen.getByRole("button", { name: "Continue" }));
  }

  const enrolment = () => {
    const twoFactor = fakeTwoStepClient();
    twoFactor.enable.mockResolvedValue({
      data: {
        totpURI: "otpauth://totp/Rumik:ada@example.com?secret=ABCDEFGHIJKLMNOP&issuer=Rumik",
        backupCodes: ["aaaaa-11111", "bbbbb-22222"],
      },
      error: null,
    });
    return twoFactor;
  };

  it.each([
    [false, "Turn on"],
    [true, "Turn off"],
  ])("offers two-step sign-in to a password account (on: %s)", async (enabled, action) => {
    renderWithProviders(
      <TwoStepAccountContext.Provider value={account(["credential"], enabled)}>
        <AccountsSettings page={page} workspaceId="ws-1" />
      </TwoStepAccountContext.Provider>,
    );
    expect(await screen.findByRole("button", { name: action })).toBeInTheDocument();
    expect(screen.getByText("Two-step sign-in")).toBeInTheDocument();
  });

  it("offers no two-step action until the session has loaded", async () => {
    renderWithProviders(
      <TwoStepAccountContext.Provider value={account(["credential"], null)}>
        <AccountsSettings page={page} workspaceId="ws-1" />
      </TwoStepAccountContext.Provider>,
    );
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("says why two-step sign-in is not offered to a Google-only account", async () => {
    renderWithProviders(
      <TwoStepAccountContext.Provider value={account(["google"], false)}>
        <AccountsSettings page={page} workspaceId="ws-1" />
      </TwoStepAccountContext.Provider>,
    );
    expect(await screen.findByText(/Google protects that sign-in/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });

  it("turns it on: password, QR code and key, a code, then the recovery codes", async () => {
    const user = userEvent.setup();
    const twoFactor = enrolment();
    renderTwoStep(false, twoFactor);
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    expect(twoFactor.enable).toHaveBeenCalledWith({ password: "correct horse" });
    expect(
      screen.getByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeInTheDocument();
    expect(screen.getByText("ABCD EFGH IJKL MNOP")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Code from the app"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    expect(screen.getByText("aaaaa-11111")).toBeInTheDocument();
    expect(screen.getByText("bbbbb-22222")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "I saved them" }));
    expect(screen.queryByText("aaaaa-11111")).toBeNull();
  });

  it("keeps the enrolment step on a wrong code", async () => {
    const user = userEvent.setup();
    const twoFactor = enrolment();
    twoFactor.verifyTotp.mockResolvedValue({ error: { code: "INVALID_CODE" } });
    renderTwoStep(false, twoFactor);
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    await user.type(screen.getByLabelText("Code from the app"), "000000");
    await user.click(screen.getByRole("button", { name: "Confirm" }));

    expect(screen.getByRole("alert")).toHaveTextContent(/that code is not right/i);
    expect(screen.queryByText("aaaaa-11111")).toBeNull();
  });

  it("turns it off and replaces the recovery codes, each with the password", async () => {
    const user = userEvent.setup();
    const twoFactor = fakeTwoStepClient();
    twoFactor.generateBackupCodes.mockResolvedValue({
      data: { backupCodes: ["ccccc-33333"] },
      error: null,
    });
    renderTwoStep(true, twoFactor);
    await user.click(await screen.findByRole("button", { name: "New recovery codes" }));
    await givePassword(user);
    expect(twoFactor.generateBackupCodes).toHaveBeenCalledWith({ password: "correct horse" });
    expect(screen.getByText("ccccc-33333")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I saved them" }));

    await user.click(screen.getByRole("button", { name: "Turn off" }));
    await givePassword(user);
    expect(twoFactor.disable).toHaveBeenCalledWith({ password: "correct horse" });
  });

  it("says a wrong password is wrong", async () => {
    const user = userEvent.setup();
    const twoFactor = fakeTwoStepClient();
    twoFactor.enable.mockResolvedValue({ data: null, error: { code: "INVALID_PASSWORD" } });
    renderTwoStep(false, twoFactor);
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    expect(screen.getByRole("alert")).toHaveTextContent("Wrong password.");
  });
});

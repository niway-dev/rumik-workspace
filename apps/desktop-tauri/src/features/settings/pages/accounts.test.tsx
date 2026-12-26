import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { visibleSettings, findSettingsPage } from "@rumik/web-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openExternalUrl } from "@/lib/open-external-url";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { AccountsSettings } from "./accounts";
import { WebActions } from "./web-actions";

const state = vi.hoisted(() => ({
  github: { ready: true, login: "ada" as string | null },
}));

vi.mock("@rumik/sync-react", () => ({ useGitHubAccount: () => state.github }));
vi.mock("@/lib/open-external-url", () => ({ openExternalUrl: vi.fn() }));

const page = findSettingsPage(
  visibleSettings({ app: "desktop", signedIn: true, role: "member", teams: [] }),
  { page: "accounts" },
)!.page;

describe("Connected accounts page", () => {
  beforeEach(() => {
    installFakeApi();
    state.github = { ready: true, login: "ada" };
  });

  it("shows the synced login and opens the web page that manages it", async () => {
    const user = userEvent.setup();
    const url = "https://web.example/w/acme/preferences";
    renderWithProviders(<AccountsSettings page={page} url={url} />);

    expect(screen.getByText("Connected as @ada")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open GitHub on the web" }));
    expect(openExternalUrl).toHaveBeenCalledWith(url);
  });

  it("says when no account is connected, and waits for the replica before saying so", () => {
    state.github = { ready: true, login: null };
    const { unmount } = renderWithProviders(<AccountsSettings page={page} />);
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    // No web app: the way there is shown, and cannot be taken.
    expect(screen.getByRole("button", { name: "Open GitHub on the web" })).toBeDisabled();
    unmount();

    state.github = { ready: false, login: null };
    renderWithProviders(<AccountsSettings page={page} />);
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
});

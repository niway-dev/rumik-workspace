import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { findSettingsPage, visibleSettings } from "@rumik/web-ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { IssuesSettings } from "./issues";

const state = vi.hoisted(() => ({ autoStart: false, setAutoStart: vi.fn() }));

vi.mock("@rumik/sync-react", () => ({
  useAutoStartOnBranchCopy: () => [state.autoStart, state.setAutoStart],
}));

const visible = visibleSettings({
  app: "desktop",
  signedIn: true,
  role: "member",
  teams: [{ id: "t1", key: "ENG", name: "Engineering", isMember: true, canManage: false }],
});
const page = findSettingsPage(visible, { page: "issues" })!.page;

function renderPage(props: Partial<Parameters<typeof IssuesSettings>[0]> = {}) {
  const open = vi.fn();
  renderWithProviders(
    <IssuesSettings
      page={page}
      teams={visible.teams}
      template="{prefix}/{key}"
      prefix="RUM"
      syncing={false}
      open={open}
      {...props}
    />,
  );
  return { open };
}

describe("Issues page", () => {
  beforeEach(() => {
    installFakeApi();
    state.setAutoStart.mockClear();
  });

  it("saves the branch copy switch and shows the workspace's template and prefix", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("switch"));
    expect(state.setAutoStart).toHaveBeenCalledWith(true);
    expect(screen.getByText("{prefix}/{key}")).toBeInTheDocument();
    expect(screen.getByText("RUM")).toBeInTheDocument();
  });

  it("opens the workflow of the chosen team", async () => {
    const user = userEvent.setup();
    const { open } = renderPage();

    await user.click(screen.getByRole("button", { name: "Engineering" }));
    expect(open).toHaveBeenCalledWith({ kind: "settings", page: "team-statuses", teamId: "t1" });
  });

  it("says a workspace without a prefix has none set", () => {
    renderPage({ prefix: undefined });

    expect(screen.getByText("Not set")).toBeInTheDocument();
    expect(screen.queryByText(/not available to you/)).not.toBeInTheDocument();
  });

  it("waits for the replica before showing any workspace value", () => {
    renderPage({ syncing: true, prefix: undefined, template: undefined });

    expect(screen.getAllByText("Syncing your workspace")).toHaveLength(3);
    expect(screen.queryByText("Not set")).not.toBeInTheDocument();
  });
});

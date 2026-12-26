import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appError } from "@rumik/convex-api/convex/lib/errors";

const { updateWorkspace, toastSuccess, toastError, setAutoStart } = vi.hoisted(() => ({
  updateWorkspace: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  setAutoStart: vi.fn(),
}));
let live: Record<string, unknown> = {};

vi.mock("convex/react", () => ({ useMutation: () => updateWorkspace }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@rumik/sync-react", () => ({ useAutoStartOnBranchCopy: () => [false, setAutoStart] }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: unknown) => unknown }) =>
    select({ hash: "", state: {} }),
  Link: ({
    to,
    params,
    hash,
    children,
    ...rest
  }: {
    to: string;
    params: Record<string, string>;
    hash?: string;
    children?: ReactNode;
  }) => (
    <a
      {...rest}
      href={`${to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")}${hash === undefined ? "" : `#${hash}`}`}
    >
      {children}
    </a>
  ),
}));

import { IssuesSettingsPage } from "../settings/issues-page";

const details = { issuePrefix: "ACM", branchNameTemplate: null as string | null };
const page = (role: "owner" | "admin" | "member" = "admin") => (
  <IssuesSettingsPage slug="acme" workspaceId="w1" role={role} />
);
const show = (workspace: Partial<typeof details> = {}) => {
  live = {
    "workspaces:getWorkspace": { ...details, ...workspace },
    "teams:listTeams": [
      { teamId: "t1", key: "ENG", name: "Engineering", isMember: true },
      { teamId: "t2", key: "OPS", name: "Operations", isMember: false },
    ],
  };
};
const template = () => screen.getByRole("textbox", { name: "Branch name template" });

beforeEach(() => {
  updateWorkspace.mockReset();
  updateWorkspace.mockResolvedValue(null);
  toastSuccess.mockReset();
  toastError.mockReset();
  setAutoStart.mockReset();
  show();
});

describe("Settings → Issues", () => {
  it("has no axe violations", async () => {
    render(page());
    await expectNoAxeViolations(document.body);
  });

  it("previews the branch name and saves only the template", async () => {
    const user = userEvent.setup();
    render(page());
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();

    await user.type(template(), "{{team}/{{KEY}-{{slug}");
    expect(screen.getByText("core/ACM-42-add-workspace-settings")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        branchNameTemplate: "{team}/{KEY}-{slug}",
      }),
    );
    expect(toastSuccess).toHaveBeenCalledWith("Workspace settings saved");
  });

  it("validates the template as the server does and blocks the save", async () => {
    const user = userEvent.setup();
    render(page());

    await user.type(template(), "feat/{{slug}{Enter}");

    expect(screen.getByRole("alert")).toHaveTextContent(/must include \{key\} or \{KEY\}/i);
    expect(updateWorkspace).not.toHaveBeenCalled();
  });

  it("resets a custom template back to the default", async () => {
    show({ branchNameTemplate: "{team}/{key}-{slug}" });
    const user = userEvent.setup();
    render(page());

    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateWorkspace).toHaveBeenCalledWith({
        workspaceId: "w1",
        branchNameTemplate: null,
      }),
    );
  });

  it("shows a server refusal on the field", async () => {
    updateWorkspace.mockRejectedValue(
      appError("VALIDATION", "branch template is too long", { field: "branchNameTemplate" }),
    );
    const user = userEvent.setup();
    render(page());

    await user.type(template(), "{{key}{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("branch template is too long");
  });

  it.each([
    ["no field", new Error("Network down")],
    ["another field", appError("VALIDATION", "Unknown time zone", { field: "timezone" })],
  ])("only toasts a failed template save that names %s", async (_, failure) => {
    updateWorkspace.mockRejectedValue(failure);
    const user = userEvent.setup();
    render(page());

    await user.type(template(), "{{key}{Enter}");

    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(template()).toHaveValue("{key}");
  });

  it("does not write back another admin's template on a field you have not touched", () => {
    const { rerender } = render(page());
    show({ branchNameTemplate: "{key}-{slug}" });
    rerender(page());

    expect(template()).toHaveValue("{key}-{slug}");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("turns the start-on-copy choice on for the member", async () => {
    const user = userEvent.setup();
    render(page("member"));
    await user.click(
      screen.getByRole("switch", { name: "Start the issue when I copy its branch name" }),
    );
    expect(setAutoStart).toHaveBeenCalledWith(true);
  });

  it("shows members the workspace values, no fields, and their own teams", () => {
    render(page("member"));

    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("ACM")).toBeInTheDocument();
    expect(screen.getByText("{type}/{key}-{slug}")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Engineering" })).toHaveAttribute(
      "href",
      "/w/acme/team/ENG/settings/statuses",
    );
    expect(screen.queryByRole("link", { name: "Operations" })).not.toBeInTheDocument();
  });

  it("offers an admin every team, in it or not", () => {
    render(page());
    expect(screen.getByRole("link", { name: "Operations" })).toBeInTheDocument();
  });
});

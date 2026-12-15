import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createWorkspace, navigate, toastError } = vi.hoisted(() => ({
  createWorkspace: vi.fn(),
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("convex/react", () => ({ useMutation: () => createWorkspace }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

import { appError } from "@rumik/convex-api/convex/lib/errors";

import { listTimeZoneGroups, timeZoneGroupDisplay } from "../derive";
import { OnboardingWizard } from "../onboarding-wizard";

const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const deviceRow = listTimeZoneGroups(deviceZone).find((row) => row.zones.includes(deviceZone))!;

function nextButton() {
  return screen.getByRole("button", { name: "Next" });
}

describe("OnboardingWizard", () => {
  beforeEach(() => {
    createWorkspace.mockReset();
    createWorkspace.mockResolvedValue({ slug: "cristian-tech" });
    navigate.mockReset();
    toastError.mockReset();
  });

  it("shows the team and time zone defaults on the last two steps", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(nextButton());
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(nextButton());

    expect(screen.getByLabelText("First team name")).toHaveValue("Core");
    expect(screen.getByLabelText("Team key")).toHaveValue("CORE");
    await user.click(nextButton());

    expect(screen.getByRole("combobox", { name: "Time zone" })).toHaveValue(
      timeZoneGroupDisplay(deviceRow),
    );
  });

  it("finds a time zone by typing in the filter and saves its IANA value", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(nextButton());
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(nextButton());
    await user.click(nextButton());

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));

    expect(timezone).toHaveValue("Peru Standard Time · GMT-5");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: "America/Lima" }),
      ),
    );
  });

  it("finds a shared row by a city name and saves the row's zone", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(nextButton());
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(nextButton());
    await user.click(nextButton());

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "new york");
    await user.click(await screen.findByRole("option", { name: /Eastern Time/ }));

    expect((timezone as HTMLInputElement).value).toMatch(/^Eastern Time · GMT-[45]$/);
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    const eastern = listTimeZoneGroups(deviceZone).find((row) =>
      row.zones.includes("America/New_York"),
    )!;
    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: eastern.value }),
      ),
    );
  });

  it("lists every row when reopened with a selected zone, and highlights that zone", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(nextButton());
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(nextButton());
    await user.click(nextButton());

    const timezone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(timezone);
    await user.type(timezone, "lima");
    await user.click(await screen.findByRole("option", { name: /Peru Standard Time/ }));
    expect(timezone).toHaveValue("Peru Standard Time · GMT-5");

    await user.click(timezone);

    const options = await screen.findAllByRole("option");
    expect(options.length).toBeGreaterThan(50);
    expect(screen.getByRole("option", { name: /^Eastern Time/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Peru Standard Time/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(timezone).toHaveValue("Peru Standard Time · GMT-5");
  });

  it("disables Next until the current step is valid", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard />);

    expect(nextButton()).toBeDisabled();
    await user.type(screen.getByLabelText("Your name"), "Cristian");
    expect(nextButton()).toBeEnabled();
    await user.click(nextButton());

    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    expect(screen.getByLabelText("Issue prefix")).toHaveValue("CT");
    expect(nextButton()).toBeEnabled();

    await user.clear(screen.getByLabelText("Issue prefix"));
    await user.type(screen.getByLabelText("Issue prefix"), "C");
    expect(nextButton()).toBeDisabled();

    await user.clear(screen.getByLabelText("Issue prefix"));
    await user.type(screen.getByLabelText("Issue prefix"), "DOC");
    expect(nextButton()).toBeDisabled();
  });

  it("creates the workspace with the expected payload on the last step", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(nextButton());
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
    await user.click(nextButton());
    await user.click(nextButton());
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() =>
      expect(createWorkspace).toHaveBeenCalledWith({
        name: "Cristian Tech",
        slug: "cristian-tech",
        issuePrefix: "CT",
        timezone: deviceZone,
        displayName: "Cristian Sotomayor",
        firstTeam: { name: "Core", key: "CORE" },
      }),
    );
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug",
      params: { slug: "cristian-tech" },
    });
  });

  it("names the stone cluster with the current step and the finished steps", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    expect(screen.getByRole("img", { name: "Step 1 of 4: You." })).toBeInTheDocument();

    await user.click(nextButton());
    expect(
      screen.getByRole("img", { name: "Step 2 of 4: Workspace. Done: You." }),
    ).toBeInTheDocument();
  });

  it("advances on Enter when the step is valid", async () => {
    const user = userEvent.setup();
    render(<OnboardingWizard sessionName="Cristian Sotomayor" />);

    await user.click(screen.getByLabelText("Your name"));
    await user.keyboard("{Enter}");
    await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech{Enter}");

    expect(screen.getByLabelText("First team name")).toHaveValue("Core");
  });

  describe("account context", () => {
    it("shows who is signed in and signs out from every step", async () => {
      const user = userEvent.setup();
      const onSignOut = vi.fn(async () => {});
      render(<OnboardingWizard email="me@example.com" onSignOut={onSignOut} />);

      expect(screen.getByText("me@example.com")).toBeInTheDocument();
      await user.type(screen.getByLabelText("Your name"), "Cristian");
      await user.click(nextButton());
      expect(screen.getByText("me@example.com")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Sign out" }));
      expect(onSignOut).toHaveBeenCalledTimes(1);
    });

    it("says so when signing out fails, and stays on the page", async () => {
      const user = userEvent.setup();
      const onSignOut = vi.fn(async () => {
        throw new Error("offline");
      });
      render(<OnboardingWizard email="me@example.com" onSignOut={onSignOut} />);

      await user.click(screen.getByRole("button", { name: "Sign out" }));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Could not sign out. Check your connection and try again.",
        ),
      );
      expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    });

    it("keeps the first-workspace title and no back link when there is no workspace", () => {
      render(<OnboardingWizard email="me@example.com" />);
      expect(screen.getByRole("heading", { name: "Create your workspace" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Back to your workspaces" })).toBeNull();
    });

    it("calls it a new workspace and links back when the person already has one", () => {
      render(<OnboardingWizard email="me@example.com" hasWorkspaces />);
      expect(screen.getByRole("heading", { name: "New workspace" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Back to your workspaces" })).toHaveAttribute(
        "href",
        "/",
      );
    });
  });

  describe("a conflict that names its field", () => {
    async function fillToLastStep(user: ReturnType<typeof userEvent.setup>) {
      await user.click(nextButton());
      await user.type(screen.getByLabelText("Workspace name"), "Cristian Tech");
      await user.click(nextButton());
      await user.click(nextButton());
    }

    it("jumps back to the slug and shows the error under it, not in a toast", async () => {
      const user = userEvent.setup();
      createWorkspace.mockRejectedValue(
        appError("CONFLICT", "Slug is already taken", { field: "slug" }),
      );
      render(<OnboardingWizard sessionName="Cristian Sotomayor" />);
      await fillToLastStep(user);
      await user.click(screen.getByRole("button", { name: "Create workspace" }));

      const slug = await screen.findByLabelText("URL slug");
      expect(slug).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent("This URL is already in use.");
      expect(toastError).not.toHaveBeenCalled();

      // Editing the slug clears the error.
      await user.type(slug, "-2");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(slug).not.toHaveAttribute("aria-invalid");
    });

    it("jumps to the team key for a taken key", async () => {
      const user = userEvent.setup();
      createWorkspace.mockRejectedValue(
        appError("CONFLICT", "Team key is already taken", { field: "key" }),
      );
      render(<OnboardingWizard sessionName="Cristian Sotomayor" />);
      await fillToLastStep(user);
      await user.click(screen.getByRole("button", { name: "Create workspace" }));

      expect(await screen.findByLabelText("Team key")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("alert")).toHaveTextContent("That team key is already in use.");
    });

    it("keeps the toast for an error with no field, on the last step", async () => {
      const user = userEvent.setup();
      createWorkspace.mockRejectedValue(appError("RATE_LIMITED", "slow down"));
      render(<OnboardingWizard sessionName="Cristian Sotomayor" />);
      await fillToLastStep(user);
      await user.click(screen.getByRole("button", { name: "Create workspace" }));

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith("Too many requests. Wait a moment and try again."),
      );
      expect(screen.getByRole("combobox", { name: "Time zone" })).toBeInTheDocument();
    });
  });
});

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createWorkspace, navigate } = vi.hoisted(() => ({
  createWorkspace: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("convex/react", () => ({ useMutation: () => createWorkspace }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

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
});

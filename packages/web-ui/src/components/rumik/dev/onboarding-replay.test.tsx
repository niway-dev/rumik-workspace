import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OnboardingReplay, type OnboardingReplayProps } from "./onboarding-replay";

function renderReplay(overrides: Partial<OnboardingReplayProps> = {}) {
  const onNotify = vi.fn();
  const onExit = vi.fn();
  const view = render(
    <OnboardingReplay
      app="web"
      host="app.rumik.test"
      sessionName="Ada Lovelace"
      email="ada@example.com"
      onNotify={onNotify}
      onExit={onExit}
      {...overrides}
    />,
  );
  return { ...view, onNotify, onExit };
}

const DESCRIPTOR = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");

afterEach(() => {
  if (DESCRIPTOR === undefined) {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  } else {
    Object.defineProperty(Navigator.prototype, "clipboard", DESCRIPTOR);
  }
});

async function reachWork(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Get started" }));
  expect(await screen.findByRole("heading", { name: "Create your workspace" })).toBeInTheDocument();
  await user.type(screen.getByLabelText("Workspace name"), "Link Test");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("heading", { name: "Set up your teams" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Create workspace" }));
  expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Invite later" }));
  expect(await screen.findByRole("heading", { name: "Bring your work" })).toBeInTheDocument();
}

describe("OnboardingReplay", () => {
  it("starts at Welcome and exits from the pill on the first step", async () => {
    const user = userEvent.setup();
    const { onExit } = renderReplay();
    expect(screen.getByRole("heading", { name: "Welcome to Rumik" })).toBeInTheDocument();
    expect(screen.getByText("Onboarding replay · nothing is saved")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Exit" }));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("walks from Welcome through two teams and an invitation link to the end", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { onExit, onNotify } = renderReplay();

    await user.click(screen.getByRole("button", { name: "Get started" }));
    expect(
      await screen.findByRole("heading", { name: "Create your workspace" }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Workspace name"), "Replay Workspace");
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByRole("heading", { name: "Set up your teams" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Design/ }));
    expect(screen.getByLabelText("Team 2 name")).toHaveValue("Design");
    await user.click(screen.getByRole("button", { name: "Create workspace" }));

    expect(await screen.findByRole("heading", { name: "Invite your people" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Email 1"), "ana@example.com");
    const createLink = screen.getByRole("button", { name: "Create invitation link" });
    await waitFor(() => expect(createLink).toBeEnabled());
    await user.click(createLink);

    const copy = await screen.findByRole("button", {
      name: "Copy the link for ana@example.com",
    });
    await user.click(copy);
    expect(writeText).toHaveBeenCalledOnce();
    const link = writeText.mock.calls[0]?.[0] as string;
    const url = new URL(link);
    expect(url.host).toBe("replay.rumik.invalid");
    expect(url.hash.slice(1)).toHaveLength(43);

    await user.click(screen.getByRole("button", { name: "Continue" }));

    const skips: [string, string][] = [
      ["Bring your work", "Draft privately when you want to"],
      ["Draft privately when you want to", "Give your agents a key"],
      ["Give your agents a key", "Docs that live next to the work"],
      ["Docs that live next to the work", "Connect GitHub"],
      ["Connect GitHub", "Learn four keys"],
      ["Learn four keys", "Your workspace is ready"],
    ];
    for (const [current, next] of skips) {
      expect(screen.getByRole("heading", { name: current })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Skip for now" }));
      expect(await screen.findByRole("heading", { name: next })).toBeInTheDocument();
    }

    await user.click(screen.getByRole("button", { name: "Open Replay Workspace" }));
    expect(onExit).toHaveBeenCalledOnce();
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("stops each settings link and says links are off", async () => {
    const user = userEvent.setup();
    const { onNotify } = renderReplay();
    await reachWork(user);

    await user.click(screen.getByRole("radio", { name: /Import from Linear/ }));
    const workLink = screen.getByRole("link", { name: /Get a key in Settings/ });
    expect(fireEvent.click(workLink)).toBe(false);
    expect(onNotify).toHaveBeenLastCalledWith("Links are off in the onboarding replay.");
    onNotify.mockClear();

    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Draft privately when you want to" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Give your agents a key" }),
    ).toBeInTheDocument();
    const agentsLink = screen.getByRole("link", { name: /Create an agent key/ });
    expect(fireEvent.click(agentsLink)).toBe(false);
    expect(onNotify).toHaveBeenLastCalledWith("Links are off in the onboarding replay.");
    onNotify.mockClear();

    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Docs that live next to the work" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(await screen.findByRole("heading", { name: "Connect GitHub" })).toBeInTheDocument();
    const githubLink = screen.getByRole("link", { name: /Connect the GitHub App/ });
    expect(fireEvent.click(githubLink)).toBe(false);
    expect(onNotify).toHaveBeenLastCalledWith("Links are off in the onboarding replay.");
    onNotify.mockClear();

    const aux = fireEvent(
      githubLink,
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
    expect(aux).toBe(false);
    expect(onNotify).toHaveBeenLastCalledWith("Links are off in the onboarding replay.");
  });
});

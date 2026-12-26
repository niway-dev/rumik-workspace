import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ShortcutAction, ShortcutEntry, ShortcutsReport } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { isCapturingShortcut } from "@/lib/shortcut-capture";
import { ShortcutsSettingsCard } from "./shortcuts-settings-card";

const link = { newNote: "new", toggleRecord: "record", openNotes: "open" } as const;
const defaults = {
  newNote: "Ctrl+Alt+N",
  toggleRecord: "Ctrl+Alt+R",
  openNotes: "Ctrl+Alt+O",
} as const;

function entry(action: ShortcutAction, over: Partial<ShortcutEntry> = {}): ShortcutEntry {
  return {
    action,
    accelerator: defaults[action],
    defaultAccelerator: defaults[action],
    state: "active",
    detail: null,
    deepLink: `rumik://notes/${link[action]}`,
    ...over,
  };
}

function report(over: Partial<ShortcutsReport> = {}): ShortcutsReport {
  return {
    entries: (["newNote", "toggleRecord", "openNotes"] as const).map((a) => entry(a)),
    wayland: false,
    fallbackRecommended: false,
    ...over,
  };
}

function api(initial: ShortcutsReport) {
  return {
    get: vi.fn(async () => initial),
    set: vi.fn(async (_a: ShortcutAction, _acc: string | null) => initial),
    reset: vi.fn(async (_a: ShortcutAction) => initial),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => initial),
  };
}

describe("ShortcutsSettingsCard", () => {
  it("shows each shortcut with its state", async () => {
    installFakeApi();
    renderWithProviders(<ShortcutsSettingsCard api={api(report())} />);
    expect(await screen.findByText("New Quick Note")).toBeInTheDocument();
    const keys = screen.getByRole("group", { name: "Ctrl+Alt+N" });
    expect([...keys.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([
      "Ctrl",
      "Alt",
      "N",
    ]);
    expect(screen.getAllByText("Active")).toHaveLength(3);
  });

  it("saves the combination the member presses and cancels on Escape", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const fake = api(report());
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Change: New Quick Note" }));
    expect(screen.getByText("Press the new keys, or Esc to cancel")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(fake.set).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Change: New Quick Note" }));
    await user.keyboard("{Control>}{Shift>}n{/Shift}{/Control}");
    await waitFor(() => expect(fake.set).toHaveBeenCalledWith("newNote", "Ctrl+Shift+N"));
  });

  it("makes the tab shortcuts stand down while it records, and only then", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const fake = api(report());
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Change: New Quick Note" }));
    expect(isCapturingShortcut()).toBe(true);
    // The OS shortcuts are handed back while recording, so a bound combination cannot fire.
    expect(fake.pause).toHaveBeenCalledTimes(1);
    expect(fake.resume).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(isCapturingShortcut()).toBe(false);
    expect(fake.resume).toHaveBeenCalledTimes(1);
  });

  it("ends the recording and registers the shortcuts again when the window loses focus", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const fake = api(report());
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Change: New Quick Note" }));
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(isCapturingShortcut()).toBe(false);
    expect(fake.resume).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Press the new keys, or Esc to cancel")).not.toBeInTheDocument();
  });

  it("pauses the OS shortcuts again when the window regains focus while recording", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const fake = api(report());
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Change: New Quick Note" }));
    expect(fake.pause).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(fake.pause).toHaveBeenCalledTimes(2);
  });

  it("shows a cleared shortcut as not set once", async () => {
    installFakeApi();
    const cleared = report({
      entries: [
        entry("newNote", { accelerator: null, state: "unassigned" }),
        entry("toggleRecord"),
        entry("openNotes"),
      ],
    });
    renderWithProviders(<ShortcutsSettingsCard api={api(cleared)} />);
    expect(await screen.findByText("Not set")).toBeInTheDocument();
  });

  it("clears and resets", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const changed = report({
      entries: [
        entry("newNote", { accelerator: "Ctrl+Alt+J" }),
        entry("toggleRecord"),
        entry("openNotes"),
      ],
    });
    const fake = api(changed);
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Clear: New Quick Note" }));
    expect(fake.set).toHaveBeenCalledWith("newNote", null);
    await user.click(screen.getByRole("button", { name: "Reset: New Quick Note" }));
    expect(fake.reset).toHaveBeenCalledWith("newNote");
    expect(screen.getByRole("button", { name: "Reset: Toggle dictation" })).toBeDisabled();
  });

  it("shows the refusal of the Rust core", async () => {
    installFakeApi();
    const user = userEvent.setup();
    const fake = api(report());
    fake.set.mockRejectedValueOnce("Use Ctrl, Alt or Super.");
    renderWithProviders(<ShortcutsSettingsCard api={fake} />);
    await user.click(await screen.findByRole("button", { name: "Change: Open Notes" }));
    await user.keyboard("n");
    expect(await screen.findByRole("alert")).toHaveTextContent("Use Ctrl, Alt or Super.");
  });

  it("on Wayland offers the xdg-open commands for every action", async () => {
    installFakeApi();
    renderWithProviders(
      <ShortcutsSettingsCard api={api(report({ wayland: true, fallbackRecommended: true }))} />,
    );
    expect(
      await screen.findByText("Wayland does not give apps global shortcuts"),
    ).toBeInTheDocument();
    expect(screen.getByText("xdg-open rumik://notes/new")).toBeInTheDocument();
    expect(screen.getByText("xdg-open rumik://notes/record")).toBeInTheDocument();
    expect(screen.getByText("xdg-open rumik://notes/open")).toBeInTheDocument();
  });

  it("on a refused combination offers the link for that action only", async () => {
    installFakeApi();
    const conflicted = report({
      fallbackRecommended: true,
      entries: [entry("newNote", { state: "conflict" }), entry("toggleRecord"), entry("openNotes")],
    });
    renderWithProviders(<ShortcutsSettingsCard api={api(conflicted)} />);
    expect(await screen.findByText("Some shortcuts could not be registered")).toBeInTheDocument();
    expect(screen.getByText("rumik://notes/new")).toBeInTheDocument();
    expect(screen.queryByText("rumik://notes/record")).not.toBeInTheDocument();
  });
});

import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { CLI_SETUP_COMMAND, MirrorSettingsCard } from "./mirror-settings-card";
import { MirrorContext, type MirrorController } from "./mirror-sync-provider";

function controller(over: Partial<MirrorController> = {}): MirrorController {
  return {
    status: "off",
    root: null,
    report: null,
    error: null,
    setRoot: vi.fn(async () => {}),
    syncNow: vi.fn(async () => {}),
    ...over,
  };
}

function renderCard(value: MirrorController) {
  installFakeApi();
  return renderWithProviders(
    <MirrorContext.Provider value={value}>
      <MirrorSettingsCard />
    </MirrorContext.Provider>,
  );
}

describe("MirrorSettingsCard", () => {
  it("saves the folder the member typed", async () => {
    const user = userEvent.setup();
    const value = controller();
    renderCard(value);
    expect(screen.getByText("The mirror is off.")).toBeInTheDocument();
    // Save shows only once something is typed.
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Mirror folder"), "/home/me/rumik");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(value.setRoot).toHaveBeenCalledWith("/home/me/rumik");
  });

  it("shows the refusal of the Rust core", async () => {
    const user = userEvent.setup();
    const value = controller({
      setRoot: vi.fn(async () => {
        throw "The mirror folder does not exist.";
      }),
    });
    renderCard(value);
    await user.type(screen.getByLabelText("Mirror folder"), "/nope");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The mirror folder does not exist.");
  });

  it("syncs on demand and turns the mirror off", async () => {
    const user = userEvent.setup();
    const value = controller({ status: "idle", root: "/home/me/rumik" });
    renderCard(value);
    await waitFor(() =>
      expect(screen.getByLabelText("Mirror folder")).toHaveValue("/home/me/rumik"),
    );
    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect(value.syncNow).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Turn off" }));
    expect(value.setRoot).toHaveBeenCalledWith(null);
  });

  it("offers Sync now only when a pass can run", () => {
    renderCard(controller({ status: "waiting", root: "/r" }));
    expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
  });

  it("lists the files that need attention, each with its reason", () => {
    renderCard(
      controller({
        status: "idle",
        root: "/r",
        report: {
          exported: 2,
          updated: 1,
          imported: 1,
          restored: 0,
          retired: 0,
          at: 1,
          attention: [
            { reason: "conflict", path: "workspace/DOC-1-a.md", docId: "d1" },
            { reason: "importError", path: "workspace/DOC-2-b.md", detail: "line 3: html" },
            { reason: "newDocument", path: "workspace/loose.md" },
          ],
        },
      }),
    );
    expect(screen.getByText(/2 added, 1 updated, 1 edits sent to your draft/)).toBeInTheDocument();
    const section = screen.getByRole("region", { name: "Needs your attention" });
    expect(section).toHaveTextContent("workspace/DOC-1-a.md");
    expect(section).toHaveTextContent("It is in your draft");
    expect(section).toHaveTextContent("cannot be imported (line 3: html)");
    expect(section).toHaveTextContent("Creating a doc from a file is not available yet");
  });

  it("tells people to use the Rumik CLI for AI agents and copies the setup command", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    renderCard(controller());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const notice = screen.getByRole("complementary", { name: "Working with AI agents?" });
    expect(notice).toHaveTextContent("for your own editing");
    expect(notice).toHaveTextContent("Rumik CLI");
    expect(notice).toHaveTextContent(CLI_SETUP_COMMAND);
    expect(CLI_SETUP_COMMAND).toBe("bun add -g rumik-cli && rumik skill install && rumik doctor");
    await user.click(screen.getByRole("button", { name: "Copy install command" }));
    expect(writeText).toHaveBeenCalledWith(CLI_SETUP_COMMAND);
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });
});

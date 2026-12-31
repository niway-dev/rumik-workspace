import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { NoteAudioDto } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DiscussNoteDialog } from "./discuss-note-dialog";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Text for the AI");

function setup({
  markdown = "Buy milk",
  paths = [] as string[],
  copies = true,
  opens = true,
} = {}) {
  installFakeApi();
  const user = userEvent.setup();
  const calls: string[] = [];
  const writeText = vi.fn(async (_text: string) => {
    calls.push("copy");
    if (!copies) throw new Error("refused");
  });
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const openApp = vi.fn(async (_app: string, _prompt: string | null) => {
    calls.push("open");
    if (!opens) throw new Error("no handler");
  });
  const parts = paths.map((_, index) => ({ audioId: `a${index}` }) as NoteAudioDto);
  const audioPaths = async () => paths;
  renderWithProviders(
    <DiscussNoteDialog
      title="Errands"
      markdown={markdown}
      audioParts={parts}
      audioPaths={audioPaths}
      onClose={() => {}}
      openApp={openApp}
    />,
  );
  return { user, writeText, openApp, calls };
}

describe("DiscussNoteDialog", () => {
  it("copies the whole note, as edited", async () => {
    const { user, writeText, openApp } = setup();
    expect(field().value).toContain("# Errands\n\nBuy milk");
    await user.type(field(), " Thanks");
    const shown = field().value;
    await user.click(screen.getByRole("button", { name: "Copy as context" }));
    expect(writeText).toHaveBeenCalledExactlyOnceWith(shown);
    expect(shown.endsWith(" Thanks")).toBe(true);
    expect(openApp).not.toHaveBeenCalled();
  });

  it.each([
    ["Claude Code", "claudeCode"],
    ["Claude Desktop", "claudeDesktop"],
    ["Codex", "codex"],
  ])("copies the text and opens %s with it", async (name, id) => {
    const { user, writeText, openApp, calls } = setup();
    const shown = field().value;
    await user.click(screen.getByRole("button", { name }));
    expect(await screen.findByRole("status")).toHaveTextContent(`${name} is opening with the text`);
    expect(openApp).toHaveBeenCalledExactlyOnceWith(id, shown);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(shown);
    expect(calls).toEqual(["copy", "open"]);
  });

  it("opens an app empty when the text is too long for it, and says so before and after", async () => {
    const { user, openApp } = setup({ markdown: "x".repeat(6_000) });
    expect(screen.getByText(/Too long to prefill in Claude Code:/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Claude Code is opening empty");
    expect(openApp).toHaveBeenLastCalledWith("claudeCode", null);
    await user.click(screen.getByRole("button", { name: "Codex" }));
    await waitFor(() => expect(openApp).toHaveBeenLastCalledWith("codex", field().value));
  });

  it("does not open an app empty when the text could not be copied", async () => {
    const { user, openApp } = setup({ markdown: "x".repeat(6_000), copies: false });
    await user.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Claude Code could not be opened");
    expect(openApp).not.toHaveBeenCalled();
  });

  it("does not claim a copy that failed", async () => {
    const { user } = setup({ copies: false });
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(await screen.findByRole("status")).not.toHaveTextContent("already copied");
  });

  it("reports an app that cannot be opened", async () => {
    const { user } = setup({ opens: false });
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Codex could not be opened");
  });

  it("says nothing about an app that answers after the text changed", async () => {
    const { user, openApp } = setup();
    let answer = () => {};
    openApp.mockImplementation(() => new Promise<void>((resolve) => (answer = resolve)));
    await user.click(screen.getByRole("button", { name: "Codex" }));
    await waitFor(() => expect(openApp).toHaveBeenCalledTimes(1));
    await user.type(field(), "!");
    await act(async () => answer());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names every app the text is too long for", () => {
    setup({ markdown: "x".repeat(15_000) });
    expect(
      screen.getByText(/in Claude Code, Claude Desktop, and Codex: they open empty/),
    ).toBeInTheDocument();
  });

  it("names the audio files only when ticked, and keeps the member's edits", async () => {
    const { user } = setup({ paths: ["/audio/$&.opus", "/audio/a2.opus"] });
    const box = await screen.findByRole("checkbox", { name: /Also mention the audio file/ });
    expect(box).not.toBeChecked();
    expect(field().value).not.toContain("/audio/");
    await user.type(field(), " Mine");
    const before = field().value;
    await user.click(box);
    expect(field().value).toContain("- /audio/$&.opus\n- /audio/a2.opus");
    await user.click(box);
    expect(field().value).toBe(before);
  });
});

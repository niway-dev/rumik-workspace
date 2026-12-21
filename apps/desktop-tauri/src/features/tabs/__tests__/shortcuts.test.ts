import { describe, expect, it } from "vitest";
import {
  isCommandMenuOpen,
  isModalOpen,
  otherDialogOpen,
  shortcutFor,
  type Shortcut,
} from "../shortcuts";

const key = (init: KeyboardEventInit & { key: string }) => new KeyboardEvent("keydown", init);
const mac = (init: KeyboardEventInit & { key: string }) => shortcutFor(key(init), true);
const other = (init: KeyboardEventInit & { key: string }) => shortcutFor(key(init), false);

describe("shortcutFor (the keyboard model)", () => {
  it("maps the mod key to Cmd on macOS and Ctrl elsewhere, never the other one", () => {
    expect(mac({ key: "t", metaKey: true })).toEqual<Shortcut>({ type: "new-tab" });
    expect(other({ key: "t", ctrlKey: true })).toEqual<Shortcut>({ type: "new-tab" });
    expect(mac({ key: "t", ctrlKey: true })).toBeNull();
    expect(other({ key: "t", metaKey: true })).toBeNull();
  });

  it("reopens the last closed tab with Shift", () => {
    expect(mac({ key: "T", metaKey: true, shiftKey: true })).toEqual({ type: "reopen" });
    expect(other({ key: "T", ctrlKey: true, shiftKey: true })).toEqual({ type: "reopen" });
  });

  it("closes a tab from the webview only off macOS: macOS gets Cmd+W from its menu", () => {
    expect(other({ key: "w", ctrlKey: true })).toEqual({ type: "close" });
    expect(mac({ key: "w", metaKey: true })).toBeNull();
  });

  it("switches to tab n with 1..8 and to the last tab with 9", () => {
    expect(mac({ key: "1", metaKey: true })).toEqual({ type: "switch", index: 0 });
    expect(other({ key: "8", ctrlKey: true })).toEqual({ type: "switch", index: 7 });
    expect(other({ key: "9", ctrlKey: true })).toEqual({ type: "switch-last" });
    expect(other({ key: "0", ctrlKey: true })).toBeNull();
  });

  it("steps between tabs with Ctrl+Tab everywhere and Cmd+Opt+arrows on macOS only", () => {
    expect(other({ key: "Tab", ctrlKey: true })).toEqual({ type: "step", by: 1 });
    expect(other({ key: "Tab", ctrlKey: true, shiftKey: true })).toEqual({ type: "step", by: -1 });
    expect(mac({ key: "Tab", ctrlKey: true })).toEqual({ type: "step", by: 1 });
    expect(mac({ key: "ArrowRight", metaKey: true, altKey: true })).toEqual({
      type: "step",
      by: 1,
    });
    expect(mac({ key: "ArrowLeft", metaKey: true, altKey: true })).toEqual({
      type: "step",
      by: -1,
    });
    // Ctrl+Alt+arrows belong to GNOME and the Windows drivers.
    expect(other({ key: "ArrowRight", ctrlKey: true, altKey: true })).toBeNull();
    expect(other({ key: "ArrowRight", metaKey: true, altKey: true })).toBeNull();
  });

  it("walks the active tab's history with Cmd+[ ] on macOS and Alt+arrows or Ctrl+[ ] elsewhere", () => {
    expect(mac({ key: "[", metaKey: true })).toEqual({ type: "history", by: -1 });
    expect(mac({ key: "]", metaKey: true })).toEqual({ type: "history", by: 1 });
    expect(other({ key: "ArrowLeft", altKey: true })).toEqual({ type: "history", by: -1 });
    expect(other({ key: "ArrowRight", altKey: true })).toEqual({ type: "history", by: 1 });
    expect(other({ key: "[", ctrlKey: true })).toEqual({ type: "history", by: -1 });
    // Opt+arrows move by word on macOS, and a bare Alt+arrow is not ours there.
    expect(mac({ key: "ArrowLeft", altKey: true })).toBeNull();
  });

  it("opens Settings with the mod key and a comma", () => {
    expect(mac({ key: ",", metaKey: true })).toEqual({ type: "settings" });
    expect(other({ key: ",", ctrlKey: true })).toEqual({ type: "settings" });
  });

  it("creates a new note with the mod key, Shift and N", () => {
    expect(mac({ key: "N", metaKey: true, shiftKey: true })).toEqual({ type: "new-note" });
    expect(other({ key: "n", ctrlKey: true, shiftKey: true })).toEqual({ type: "new-note" });
  });

  it("leaves plain typing, other chords, key repeat and IME composition alone", () => {
    expect(other({ key: "t" })).toBeNull();
    expect(other({ key: "c", ctrlKey: true })).toBeNull();
    expect(other({ key: "t", ctrlKey: true, altKey: true })).toBeNull();
    expect(other({ key: "w", ctrlKey: true, isComposing: true })).toBeNull();
  });
});

describe("isModalOpen", () => {
  it("is true for an alert dialog too, which Base UI renders without aria-modal", () => {
    const alert = document.createElement("div");
    alert.setAttribute("role", "alertdialog");
    document.body.append(alert);
    expect(isModalOpen(document)).toBe(true);
    alert.remove();
  });

  it("is true while a dialog or an aria-modal element is in the document", () => {
    expect(isModalOpen(document)).toBe(false);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    expect(isModalOpen(document)).toBe(true);
    dialog.remove();
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(isModalOpen(document)).toBe(true);
    modal.remove();
    expect(isModalOpen(document)).toBe(false);
  });

  it("maps the mod key plus N to the New menu and plus K to the command menu", () => {
    expect(mac({ key: "n", metaKey: true })).toEqual<Shortcut>({ type: "new-menu" });
    expect(other({ key: "N", ctrlKey: true })).toEqual<Shortcut>({ type: "new-menu" });
    expect(mac({ key: "k", metaKey: true })).toEqual<Shortcut>({ type: "command-menu" });
    expect(other({ key: "k", ctrlKey: true })).toEqual<Shortcut>({ type: "command-menu" });
  });

  it("leaves N and K alone with the wrong modifier, Shift or Alt", () => {
    expect(mac({ key: "n", ctrlKey: true })).toBeNull();
    expect(other({ key: "k", metaKey: true })).toBeNull();
    expect(mac({ key: "n", metaKey: true, shiftKey: true, altKey: true })).toBeNull();
    expect(other({ key: "k", ctrlKey: true, altKey: true })).toBeNull();
    expect(other({ key: "k" })).toBeNull();
  });

  it("tells the command menu apart from another open dialog", () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("data-command-menu", "");
    document.body.append(menu);
    expect(isCommandMenuOpen(document)).toBe(true);
    expect(otherDialogOpen(document)).toBe(false);
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    document.body.append(other);
    expect(otherDialogOpen(document)).toBe(true);
    menu.remove();
    other.remove();
    expect(isCommandMenuOpen(document)).toBe(false);
  });
});

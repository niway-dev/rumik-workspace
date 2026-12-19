import { describe, expect, it } from "vitest";
import type { ShortcutsReport } from "@/bindings";
import { acceleratorFromKeyEvent, fallbackCommand, fallbackEntries } from "./shortcuts-model";

const press = (
  code: string,
  mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {},
) =>
  acceleratorFromKeyEvent({
    code,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
  });

describe("acceleratorFromKeyEvent", () => {
  it("uses the physical key and orders modifiers", () => {
    expect(press("KeyN", { ctrlKey: true, shiftKey: true })).toBe("Ctrl+Shift+N");
    expect(press("Digit5", { altKey: true, metaKey: true })).toBe("Alt+Super+5");
    expect(press("F5", { ctrlKey: true })).toBe("Ctrl+F5");
    expect(press("ArrowUp", { ctrlKey: true, altKey: true })).toBe("Ctrl+Alt+ArrowUp");
  });

  it("returns null while only modifiers are held", () => {
    expect(press("ControlLeft", { ctrlKey: true })).toBeNull();
    expect(press("ShiftRight", { shiftKey: true })).toBeNull();
    expect(press("MetaLeft", { metaKey: true })).toBeNull();
  });

  it("returns null for a key that cannot be a global shortcut", () => {
    expect(press("Escape")).toBeNull();
    expect(press("IntlBackslash", { ctrlKey: true })).toBeNull();
  });
});

const entry = (action: "newNote" | "toggleRecord" | "openNotes", state: "active" | "conflict") => ({
  action,
  accelerator: "Ctrl+Alt+N",
  defaultAccelerator: "Ctrl+Alt+N",
  state,
  detail: null,
  deepLink: `rumik://notes/${action === "newNote" ? "new" : action === "openNotes" ? "open" : "record"}`,
});

describe("fallback helpers", () => {
  it("builds the xdg-open command from the deep link", () => {
    expect(fallbackCommand(entry("newNote", "active"))).toBe("xdg-open rumik://notes/new");
  });

  it("lists nothing when no fallback is recommended", () => {
    const report: ShortcutsReport = {
      entries: [entry("newNote", "active")],
      wayland: false,
      fallbackRecommended: false,
    };
    expect(fallbackEntries(report)).toEqual([]);
  });

  it("lists every action on Wayland and only the refused ones elsewhere", () => {
    const entries = [entry("newNote", "active"), entry("openNotes", "conflict")];
    expect(fallbackEntries({ entries, wayland: true, fallbackRecommended: true })).toHaveLength(2);
    expect(
      fallbackEntries({ entries, wayland: false, fallbackRecommended: true }).map((e) => e.action),
    ).toEqual(["openNotes"]);
  });
});

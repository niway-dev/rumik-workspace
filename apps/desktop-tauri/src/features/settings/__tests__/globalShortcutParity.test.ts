import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GLOBAL_SHORTCUT_ACTIONS, GLOBAL_SHORTCUT_CATALOG } from "@rumik/domain/shortcuts";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const rust = readFileSync(resolve(here, "../../../../src-tauri/src/shortcuts.rs"), "utf8");

const RUST_VARIANTS = {
  newNote: "NewNote",
  toggleRecord: "ToggleRecord",
  openNotes: "OpenNotes",
} as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("GLOBAL_SHORTCUT_CATALOG parity with Rust shortcuts.rs", () => {
  it("maps every action to its own key and deep link in Rust", () => {
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const spec = GLOBAL_SHORTCUT_CATALOG[action];
      const variant = RUST_VARIANTS[action];
      expect(rust).toMatch(
        new RegExp(`ShortcutAction::${variant}\\s*=>\\s*"${escapeRegExp(spec.action)}"`),
      );
      expect(rust).toMatch(
        new RegExp(`ShortcutAction::${variant}\\s*=>\\s*"${escapeRegExp(spec.deepLink)}"`),
      );
    }
  });

  it("pins each per-OS default and the openNotes absence to Bindings::defaults", () => {
    const { newNote, toggleRecord, openNotes } = GLOBAL_SHORTCUT_CATALOG;
    expect(newNote.defaultAccelerator.mac).toBe("Cmd+Ctrl+N");
    expect(toggleRecord.defaultAccelerator.mac).toBe("Ctrl+Alt+D");
    expect(newNote.defaultAccelerator.other).toBe("Ctrl+Alt+N");
    expect(toggleRecord.defaultAccelerator.other).toBe("Alt+Shift+D");
    expect(openNotes.defaultAccelerator).toEqual({ mac: null, other: null });
    const mac = /Platform::Mac\s*=>\s*\("([^"]+)",\s*"([^"]+)"\)/.exec(rust);
    const other = /Platform::Other\s*=>\s*\("([^"]+)",\s*"([^"]+)"\)/.exec(rust);
    expect(mac?.[1]).toBe(newNote.defaultAccelerator.mac);
    expect(mac?.[2]).toBe(toggleRecord.defaultAccelerator.mac);
    expect(other?.[1]).toBe(newNote.defaultAccelerator.other);
    expect(other?.[2]).toBe(toggleRecord.defaultAccelerator.other);
    expect(rust).toMatch(/new_note:\s*Some\(new_note\.to_string\(\)\)/);
    expect(rust).toMatch(/toggle_record:\s*Some\(toggle_record\.to_string\(\)\)/);
    expect(rust).toMatch(/open_notes:\s*None/);
  });
});

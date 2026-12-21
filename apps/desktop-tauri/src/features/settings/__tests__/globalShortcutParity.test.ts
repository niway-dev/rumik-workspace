import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GLOBAL_SHORTCUT_ACTIONS, GLOBAL_SHORTCUT_CATALOG } from "@rumik/domain/shortcuts";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const rust = readFileSync(resolve(here, "../../../../src-tauri/src/shortcuts.rs"), "utf8");

describe("GLOBAL_SHORTCUT_CATALOG parity with Rust shortcuts.rs", () => {
  it("lists every OS-global action and its deep link", () => {
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      expect(rust).toContain(action);
      expect(rust).toContain(GLOBAL_SHORTCUT_CATALOG[action].deepLink);
    }
  });

  it("pins the per-OS default accelerators to Bindings::defaults", () => {
    const { newNote, toggleRecord, openNotes } = GLOBAL_SHORTCUT_CATALOG;
    expect(newNote.defaultAccelerator.mac).toBe("Cmd+Ctrl+N");
    expect(toggleRecord.defaultAccelerator.mac).toBe("Ctrl+Alt+D");
    expect(newNote.defaultAccelerator.other).toBe("Ctrl+Alt+N");
    expect(toggleRecord.defaultAccelerator.other).toBe("Alt+Shift+D");
    expect(openNotes.defaultAccelerator).toEqual({ mac: null, other: null });
    expect(rust).toContain(
      `Platform::Mac => ("${newNote.defaultAccelerator.mac}", "${toggleRecord.defaultAccelerator.mac}")`,
    );
    expect(rust).toContain(
      `Platform::Other => ("${newNote.defaultAccelerator.other}", "${toggleRecord.defaultAccelerator.other}")`,
    );
  });
});

import { SHORTCUT_CAPTURE_ATTRIBUTE, isShortcutSuppressed } from "@rumik/web-ui";
import { afterEach, describe, expect, it } from "vitest";
import { isCapturingShortcut, setCapturingShortcut } from "../shortcut-capture";

afterEach(() => setCapturingShortcut(false));

describe("the shortcut-capture flag", () => {
  it("is mirrored in the DOM so the shared shortcut guard stands down while it records", () => {
    const event = new KeyboardEvent("keydown", { key: "c" });
    expect(isShortcutSuppressed(event, document, true)).toBe(false);
    setCapturingShortcut(true);
    expect(isCapturingShortcut()).toBe(true);
    expect(document.documentElement.hasAttribute(SHORTCUT_CAPTURE_ATTRIBUTE)).toBe(true);
    expect(isShortcutSuppressed(event, document, true)).toBe(true);
    setCapturingShortcut(false);
    expect(document.documentElement.hasAttribute(SHORTCUT_CAPTURE_ATTRIBUTE)).toBe(false);
    expect(isShortcutSuppressed(event, document, true)).toBe(false);
  });
});

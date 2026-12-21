import { describe, expect, it } from "vitest";
import {
  bindingKeys,
  createPureShortcutMatcher,
  formatShortcutKeys,
  matchesKeyBinding,
  matchesShortcut,
  matchSingleKeyShortcut,
  SEQUENCE_TIMEOUT_MS,
  type KeyBinding,
  type KeyEventLike,
  type ShortcutSpec,
} from "..";

type Init = Partial<KeyEventLike>;

const press = (key: string, init: Init = {}): KeyEventLike => ({
  key,
  code: "",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
  isComposing: false,
  ...init,
});

const CHORDS: ShortcutSpec[] = [
  {
    id: "go-issues",
    scope: "navigation",
    label: "Issues",
    description: "Go to Issues",
    i18nKey: "shortcuts.inApp.goIssues",
    rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
  },
  {
    id: "create",
    scope: "issues",
    label: "Create",
    description: "Create issue",
    i18nKey: "shortcuts.inApp.create",
    rows: [{ binding: { type: "key", key: "c" } }],
  },
];

describe("matchesShortcut", () => {
  it("matches Create issue as bare C on both apps", () => {
    expect(matchesShortcut("createIssue", press("c"), { app: "web", os: "mac" })).toBe(true);
    expect(
      matchesShortcut("createIssue", press("C", { shiftKey: true }), { app: "web", os: "other" }),
    ).toBe(true);
    expect(
      matchesShortcut("createIssue", press("c", { metaKey: true }), { app: "web", os: "mac" }),
    ).toBe(false);
  });

  it("matches the New menu as N on web and Cmd/Ctrl+N on desktop", () => {
    expect(matchesShortcut("newMenu", press("n"), { app: "web", os: "mac" })).toBe(true);
    expect(
      matchesShortcut("newMenu", press("n", { metaKey: true }), { app: "web", os: "mac" }),
    ).toBe(false);
    expect(
      matchesShortcut("newMenu", press("n", { metaKey: true }), { app: "desktop", os: "mac" }),
    ).toBe(true);
    expect(
      matchesShortcut("newMenu", press("n", { ctrlKey: true }), { app: "desktop", os: "other" }),
    ).toBe(true);
    expect(
      matchesShortcut("newMenu", press("n", { ctrlKey: true }), { app: "desktop", os: "mac" }),
    ).toBe(false);
  });

  it("skips the native macOS Cmd+W for Close tab but matches it off macOS", () => {
    const cmdW = press("w", { metaKey: true });
    expect(matchesShortcut("tabClose", cmdW, { app: "desktop", os: "mac" })).toBe(false);
    expect(
      matchesShortcut("tabClose", cmdW, { app: "desktop", os: "mac", includeNative: true }),
    ).toBe(true);
    expect(
      matchesShortcut("tabClose", press("w", { ctrlKey: true }), { app: "desktop", os: "other" }),
    ).toBe(true);
    expect(matchSingleKeyShortcut(cmdW, { app: "desktop", os: "mac" })).toBeNull();
  });

  it("matches copyBranch on the period key, dot and > with Cmd or Ctrl", () => {
    const mac = { app: "web", os: "mac", anyMod: true } as const;
    expect(matchesShortcut("copyBranch", press(".", { metaKey: true, shiftKey: true }), mac)).toBe(
      true,
    );
    expect(matchesShortcut("copyBranch", press(">", { ctrlKey: true, shiftKey: true }), mac)).toBe(
      true,
    );
    expect(
      matchesShortcut(
        "copyBranch",
        press(":", { code: "Period", ctrlKey: true, shiftKey: true }),
        mac,
      ),
    ).toBe(true);
    expect(
      matchesShortcut(
        "copyBranch",
        press(".", { metaKey: true, shiftKey: true, altKey: true }),
        mac,
      ),
    ).toBe(false);
    expect(matchesShortcut("copyBranch", press(".", { metaKey: true }), mac)).toBe(false);
    expect(matchesShortcut("copyBranch", press(".", { shiftKey: true }), mac)).toBe(false);
  });

  it("matches tabSwitch for digits 1 to 8 and rejects 0 and 9", () => {
    for (let digit = 1; digit <= 8; digit += 1) {
      expect(
        matchesShortcut("tabSwitch", press(String(digit), { metaKey: true }), {
          app: "desktop",
          os: "mac",
        }),
      ).toBe(true);
    }
    expect(
      matchesShortcut("tabSwitch", press("0", { metaKey: true }), { app: "desktop", os: "mac" }),
    ).toBe(false);
    expect(
      matchesShortcut("tabSwitch", press("9", { metaKey: true }), { app: "desktop", os: "mac" }),
    ).toBe(false);
  });
});

describe("matchesKeyBinding", () => {
  const cmdT: KeyBinding = { type: "key", key: "t", mod: true };

  it("needs the right modifier for the operating system", () => {
    expect(matchesKeyBinding(cmdT, press("t", { metaKey: true }), "mac")).toBe(true);
    expect(matchesKeyBinding(cmdT, press("t", { ctrlKey: true }), "mac")).toBe(false);
    expect(matchesKeyBinding(cmdT, press("t", { ctrlKey: true }), "other")).toBe(true);
    expect(matchesKeyBinding(cmdT, press("t", { metaKey: true }), "other")).toBe(false);
  });

  it("does not take Cmd+Shift+T for Cmd+T, nor Cmd+Alt+T", () => {
    expect(matchesKeyBinding(cmdT, press("T", { metaKey: true, shiftKey: true }), "mac")).toBe(
      false,
    );
    expect(matchesKeyBinding(cmdT, press("t", { metaKey: true, altKey: true }), "mac")).toBe(false);
  });

  it("takes a capital letter for a bare key", () => {
    expect(
      matchesKeyBinding({ type: "key", key: "c" }, press("C", { shiftKey: true }), "mac"),
    ).toBe(true);
    expect(matchesKeyBinding({ type: "key", key: "c" }, press("c", { metaKey: true }), "mac")).toBe(
      false,
    );
  });

  it("takes the period key on any layout when codes/aliases are declared", () => {
    const binding: KeyBinding = {
      type: "key",
      key: ".",
      mod: true,
      shift: true,
      codes: ["Period"],
      aliases: [">"],
    };
    expect(
      matchesKeyBinding(
        binding,
        press(">", { code: "Period", metaKey: true, shiftKey: true }),
        "mac",
      ),
    ).toBe(true);
    expect(
      matchesKeyBinding(
        binding,
        press("x", { code: "KeyX", metaKey: true, shiftKey: true }),
        "mac",
      ),
    ).toBe(false);
  });

  it("accepts either Cmd or Ctrl for mod bindings when anyMod is true", () => {
    expect(matchesKeyBinding(cmdT, press("t", { metaKey: true }), "mac", { anyMod: true })).toBe(
      true,
    );
    expect(matchesKeyBinding(cmdT, press("t", { ctrlKey: true }), "mac", { anyMod: true })).toBe(
      true,
    );
    expect(matchesKeyBinding(cmdT, press("t"), "mac", { anyMod: true })).toBe(false);
  });

  it("never matches while an IME composition is active", () => {
    expect(matchesKeyBinding(cmdT, press("t", { metaKey: true, isComposing: true }), "mac")).toBe(
      false,
    );
    expect(
      matchesKeyBinding({ type: "key", key: "c" }, press("c", { isComposing: true }), "mac"),
    ).toBe(false);
    expect(
      matchesShortcut("createIssue", press("c", { isComposing: true }), {
        app: "web",
        os: "mac",
      }),
    ).toBe(false);
    expect(
      matchSingleKeyShortcut(press("c", { isComposing: true }), { app: "web", os: "mac" }),
    ).toBeNull();
  });
});

describe("createPureShortcutMatcher", () => {
  const matcher = (
    extra: {
      now?: () => number;
      isSuppressed?: (event: KeyEventLike, bare: boolean) => boolean;
      app?: "web" | "desktop";
      os?: "mac" | "other";
    } = {},
  ) =>
    createPureShortcutMatcher({
      app: extra.app ?? "web",
      os: extra.os ?? "mac",
      table: CHORDS,
      ...(extra.now !== undefined ? { now: extra.now } : {}),
      ...(extra.isSuppressed !== undefined ? { isSuppressed: extra.isSuppressed } : {}),
    });

  it("resolves G C before bare C", () => {
    const instance = matcher();
    expect(instance.match(press("g"))).toBeNull();
    expect(instance.match(press("i"))).toBe("go-issues");
    expect(instance.match(press("c"))).toBe("create");
    const issues = createPureShortcutMatcher({
      app: "web",
      os: "mac",
      table: [
        ...CHORDS,
        {
          id: "go-calendar",
          scope: "navigation",
          label: "Calendar",
          description: "Go to Calendar",
          i18nKey: "shortcuts.inApp.goCalendar",
          rows: [{ binding: { type: "sequence", keys: ["g", "c"] } }],
        },
      ],
    });
    expect(issues.match(press("g"))).toBeNull();
    expect(issues.match(press("c"))).toBe("go-calendar");
    expect(issues.match(press("c"))).toBe("create");
  });

  it("forgets the first key after the timeout", () => {
    let time = 0;
    const instance = matcher({ now: () => time });
    instance.match(press("g"));
    time = SEQUENCE_TIMEOUT_MS + 1;
    expect(instance.match(press("i"))).toBeNull();
  });

  it("forgets the first key when another key follows, and on reset", () => {
    const instance = matcher();
    instance.match(press("g"));
    expect(instance.match(press("x"))).toBeNull();
    expect(instance.match(press("i"))).toBeNull();
    instance.match(press("g"));
    instance.reset();
    expect(instance.match(press("i"))).toBeNull();
  });

  it("delegates stand-down checks to isSuppressed with the bare flag", () => {
    const seen: boolean[] = [];
    const instance = matcher({
      isSuppressed: (_event, bare) => {
        seen.push(bare);
        return true;
      },
    });
    expect(instance.match(press("c"))).toBeNull();
    instance.match(press("k", { metaKey: true }));
    expect(seen).toEqual([true]);
    expect(instance.match(press("g"))).toBeNull();
    expect(instance.match(press("i"))).toBeNull();
    expect(seen).toContain(true);
  });

  it("ignores key presses while composing", () => {
    const instance = matcher();
    expect(instance.match(press("c", { isComposing: true }))).toBeNull();
    expect(instance.match(press("g", { isComposing: true }))).toBeNull();
    expect(instance.match(press("i"))).toBeNull();
  });

  it("matches named keys in sequences case-insensitively", () => {
    const instance = createPureShortcutMatcher({
      app: "web",
      os: "mac",
      table: [
        {
          id: "go-enter",
          scope: "navigation",
          label: "Go Enter",
          description: "Go Enter",
          i18nKey: "shortcuts.inApp.goEnter",
          rows: [{ binding: { type: "sequence", keys: ["g", "Enter"] } }],
        },
      ],
    });
    expect(instance.match(press("G"))).toBeNull();
    expect(instance.match(press("Enter"))).toBe("go-enter");
    expect(instance.match(press("g"))).toBeNull();
    expect(instance.match(press("ENTER"))).toBe("go-enter");
  });
});

describe("formatting bindings", () => {
  it("keeps the + separator unless every modifier is a macOS glyph", () => {
    expect(formatShortcutKeys(["⌘", "K"], { os: "mac" })).toBe("⌘K");
    expect(formatShortcutKeys(["⌘", "⇧", "N"], { os: "mac" })).toBe("⌘⇧N");
    expect(formatShortcutKeys(["⌘", "Ctrl", "N"], { os: "mac" })).toBe("⌘+Ctrl+N");
    expect(formatShortcutKeys(["Ctrl", "K"], { os: "other" })).toBe("Ctrl+K");
  });

  it("deduplicates mod + ctrl on non-macOS systems", () => {
    const binding: KeyBinding = { type: "key", key: "x", mod: true, ctrl: true };
    expect(bindingKeys(binding, "other")).toEqual(["Ctrl", "X"]);
    expect(bindingKeys(binding, "mac")).toEqual(["⌘", "Ctrl", "X"]);
  });
});

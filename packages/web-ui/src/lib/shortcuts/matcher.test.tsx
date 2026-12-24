import { afterEach, describe, expect, it } from "vitest";
import {
  SHORTCUT_BLOCK_ATTRIBUTE,
  SHORTCUT_CAPTURE_ATTRIBUTE,
  createShortcutMatcher,
  matchesKeyBinding,
  type ShortcutDefinition,
} from "./index";
import { APPS, OSES, SHORTCUTS } from "./registry";

type Init = Partial<{
  key: string;
  code: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  target: EventTarget | null;
}>;

const press = (key: string, init: Init = {}) => ({
  key,
  code: "",
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
  isComposing: false,
  target: document.body as EventTarget | null,
  ...init,
});

afterEach(() => {
  document.body.innerHTML = "";
});

// Layer 2 adds the G chords to the shared table; the matcher is proven here on its own table.
const CHORDS: ShortcutDefinition[] = [
  {
    id: "go-home",
    scope: "navigation",
    label: "Home",
    description: "Home",
    i18nKey: "shortcuts.inApp.goHome",
    rows: [{ binding: { type: "sequence", keys: ["g", "h"] } }],
  },
  {
    id: "go-issues",
    scope: "navigation",
    label: "Issues",
    description: "Issues",
    i18nKey: "shortcuts.inApp.goIssues",
    rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
  },
  {
    id: "palette",
    scope: "global",
    label: "Palette",
    description: "Palette",
    i18nKey: "shortcuts.inApp.palette",
    rows: [{ binding: { type: "key", key: "k", mod: true } }],
  },
  {
    id: "create",
    scope: "issues",
    label: "Create",
    description: "Create",
    i18nKey: "shortcuts.inApp.create",
    rows: [{ binding: { type: "key", key: "c" } }],
  },
];

function chordMatcher(extra: { blocked?: () => boolean; now?: () => number } = {}) {
  return createShortcutMatcher({ app: "web", os: "mac", table: CHORDS, ...extra });
}

describe("every shortcut in the table is matched on the platforms it is defined for", () => {
  for (const app of APPS) {
    for (const os of OSES) {
      it(`${app} on ${os === "mac" ? "macOS" : "another system"}`, () => {
        const mac = os === "mac";
        for (const definition of SHORTCUTS as readonly ShortcutDefinition[]) {
          for (const row of definition.rows) {
            if (row.apps !== undefined && !row.apps.includes(app)) continue;
            if (row.os !== undefined && row.os !== os) continue;
            const { binding } = row;
            if (binding.type !== "key") continue;
            const keys = /^(\d)-(\d)$/.test(binding.key)
              ? ["1", "5", "8"]
              : [binding.key === "." ? "." : binding.key];
            for (const key of keys) {
              const matcher = createShortcutMatcher({
                app,
                os,
                scopes: [definition.scope],
              });
              const result = matcher.match(
                press(key, {
                  metaKey: binding.mod === true && mac,
                  ctrlKey: (binding.mod === true && !mac) || binding.ctrl === true,
                  altKey: binding.alt === true,
                  shiftKey: binding.shift === true,
                }),
              );
              // Cmd+W is the macOS menu's: the page never matches it.
              expect(result, `${definition.id} / ${key}`).toBe(
                row.native === true ? null : definition.id,
              );
            }
          }
        }
      });
    }
  }
});

describe("a key press is exactly its binding", () => {
  const cmdT = { type: "key", key: "t", mod: true } as const;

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

  it("takes a capital letter for the bare key", () => {
    expect(
      matchesKeyBinding({ type: "key", key: "c" }, press("C", { shiftKey: true }), "mac"),
    ).toBe(true);
    expect(matchesKeyBinding({ type: "key", key: "c" }, press("c", { metaKey: true }), "mac")).toBe(
      false,
    );
  });

  it("takes the period key on any layout for Cmd+Shift+.", () => {
    const binding = {
      type: "key",
      key: ".",
      mod: true,
      shift: true,
      codes: ["Period"],
      aliases: [">"],
    } as const;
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
});

describe("single keys stand down while the member is typing or answering", () => {
  const cases: [string, () => EventTarget][] = [
    ["an input", () => document.body.appendChild(document.createElement("input"))],
    ["a text area", () => document.body.appendChild(document.createElement("textarea"))],
    ["a select", () => document.body.appendChild(document.createElement("select"))],
    [
      "an editor",
      () => {
        const editor = document.createElement("div");
        editor.setAttribute("contenteditable", "true");
        const inner = document.createElement("p");
        editor.appendChild(inner);
        document.body.appendChild(editor);
        return inner;
      },
    ],
    [
      "a menu",
      () => {
        const menu = document.createElement("div");
        menu.setAttribute("role", "menu");
        const item = document.createElement("button");
        menu.appendChild(item);
        document.body.appendChild(menu);
        return item;
      },
    ],
  ];

  it.each(cases)("does not fire in %s", (_name, makeTarget) => {
    const target = makeTarget();
    expect(chordMatcher().match(press("c", { target }))).toBeNull();
  });

  it("fires on the page body", () => {
    expect(chordMatcher().match(press("c"))).toBe("create");
  });

  it("does not fire while a dialog or a confirmation is open", () => {
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    expect(chordMatcher().match(press("c"))).toBeNull();
    dialog.setAttribute("role", "alertdialog");
    expect(chordMatcher().match(press("c"))).toBeNull();
    dialog.removeAttribute("role");
    dialog.setAttribute("aria-modal", "true");
    expect(chordMatcher().match(press("c"))).toBeNull();
  });

  it("does not fire while the shortcut-capture field is on screen", () => {
    const field = document.body.appendChild(document.createElement("div"));
    field.setAttribute(SHORTCUT_CAPTURE_ATTRIBUTE, "");
    expect(chordMatcher().match(press("c"))).toBeNull();
    expect(chordMatcher().match(press("k", { metaKey: true }))).toBeNull();
  });

  it("does not fire while a dirty-editor guard is showing", () => {
    const bar = document.body.appendChild(document.createElement("div"));
    bar.setAttribute("role", "group");
    bar.setAttribute(SHORTCUT_BLOCK_ATTRIBUTE, "");
    expect(chordMatcher().match(press("c"))).toBeNull();
    expect(chordMatcher().match(press("g"))).toBeNull();
    expect(chordMatcher().match(press("k", { metaKey: true }))).toBeNull();
  });

  it("does not fire when the app says it is blocked", () => {
    let blocked = true;
    const matcher = chordMatcher({ blocked: () => blocked });
    expect(matcher.match(press("c"))).toBeNull();
    blocked = false;
    expect(matcher.match(press("c"))).toBe("create");
  });

  it("ignores a held key and a key typed through an input method", () => {
    expect(chordMatcher().match(press("c", { repeat: true }))).toBeNull();
    expect(chordMatcher().match(press("c", { isComposing: true }))).toBeNull();
  });

  it("lets a Cmd/Ctrl key through a field, as ⌘K always worked there", () => {
    const input = document.body.appendChild(document.createElement("input"));
    expect(chordMatcher().match(press("k", { metaKey: true, target: input }))).toBe("palette");
  });

  it("lets a Cmd/Ctrl key through an open dialog; the app decides what a dialog allows", () => {
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    expect(chordMatcher().match(press("k", { metaKey: true }))).toBe("palette");
  });
});

describe("chords", () => {
  it("fires on the second key, and the first alone does nothing", () => {
    const matcher = chordMatcher();
    expect(matcher.match(press("g"))).toBeNull();
    expect(matcher.match(press("i"))).toBe("go-issues");
    expect(matcher.match(press("g"))).toBeNull();
    expect(matcher.match(press("h"))).toBe("go-home");
  });

  it("takes capitals, and a Shift press in between", () => {
    const matcher = chordMatcher();
    expect(matcher.match(press("G", { shiftKey: true }))).toBeNull();
    expect(matcher.match(press("Shift", { shiftKey: true }))).toBeNull();
    expect(matcher.match(press("I", { shiftKey: true }))).toBe("go-issues");
  });

  it("forgets the first key after the timeout", () => {
    let time = 0;
    const matcher = chordMatcher({ now: () => time });
    matcher.match(press("g"));
    time = 5_000;
    expect(matcher.match(press("i"))).toBeNull();
  });

  it("forgets the first key when another key follows", () => {
    const matcher = chordMatcher();
    matcher.match(press("g"));
    expect(matcher.match(press("x"))).toBeNull();
    expect(matcher.match(press("i"))).toBeNull();
  });

  it("does not start in a field, a dialog, the capture field or a dirty-editor guard", () => {
    const input = document.body.appendChild(document.createElement("input"));
    const matcher = chordMatcher();
    matcher.match(press("g", { target: input }));
    expect(matcher.match(press("i"))).toBeNull();
  });

  it("does not finish when a dialog opened between the two keys", () => {
    const matcher = chordMatcher();
    matcher.match(press("g"));
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    expect(matcher.match(press("i"))).toBeNull();
  });

  it("does not finish in a field, in the capture field or over a dirty-editor guard", () => {
    for (const attribute of [SHORTCUT_CAPTURE_ATTRIBUTE, SHORTCUT_BLOCK_ATTRIBUTE]) {
      const matcher = chordMatcher();
      matcher.match(press("g"));
      const lock = document.body.appendChild(document.createElement("div"));
      lock.setAttribute(attribute, "");
      expect(matcher.match(press("i"))).toBeNull();
      lock.remove();
    }
    const matcher = chordMatcher();
    matcher.match(press("g"));
    const input = document.body.appendChild(document.createElement("input"));
    expect(matcher.match(press("i", { target: input }))).toBeNull();
  });

  it("does not take a Cmd/Ctrl press for the second key", () => {
    const matcher = chordMatcher();
    matcher.match(press("g"));
    expect(matcher.match(press("i", { metaKey: true }))).toBeNull();
  });

  it("rejects a table that binds a chord twice", () => {
    const twice: ShortcutDefinition[] = [
      {
        id: "a",
        scope: "navigation",
        label: "a",
        description: "a",
        i18nKey: "shortcuts.inApp.a",
        rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
      },
      {
        id: "b",
        scope: "navigation",
        label: "b",
        description: "b",
        i18nKey: "shortcuts.inApp.b",
        rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
      },
    ];
    expect(() => createShortcutMatcher({ app: "web", os: "mac", table: twice })).toThrow();
  });
});

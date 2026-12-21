import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GLOBAL_SHORTCUT_ACTIONS, GLOBAL_SHORTCUT_CATALOG } from "@rumik/domain/shortcuts";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const rust = readFileSync(resolve(here, "../../../../src-tauri/src/shortcuts.rs"), "utf8");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** `NewNote` -> `newNote`, `OpenNotes` -> `openNotes`. */
function camelCase(variant: string): string {
  return variant.charAt(0).toLowerCase() + variant.slice(1);
}

/** The semantically meaningful text of a Rust match block body, without comments or whitespace. */
function stripRustComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

/** The body of `enum ShortcutAction { ... }`, variants in declaration order. */
function enumVariants(source: string, enumName: string): string[] {
  const match = new RegExp(`\\benum\\s+${escapeRegExp(enumName)}\\s*\\{([\\s\\S]*?)\\}`).exec(
    source,
  );
  expect(match, `enum ${enumName} not found in shortcuts.rs`).not.toBeNull();
  const body = stripRustComments(match![1] ?? "");
  return body
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const variant = /^[A-Za-z_][A-Za-z0-9_]*/.exec(entry)?.[0];
      expect(variant, `unparseable variant in enum ${enumName}: ${entry}`).toBeDefined();
      return variant!;
    });
}

/** The variants listed in `ShortcutAction::ALL`. */
function allVariants(source: string): string[] {
  const match = /\bconst\s+ALL\s*:[^=]*=\s*\[([\s\S]*?)\]/.exec(source);
  expect(match, "ShortcutAction::ALL not found in shortcuts.rs").not.toBeNull();
  const body = stripRustComments(match![1] ?? "");
  return [...body.matchAll(/ShortcutAction::([A-Za-z_][A-Za-z0-9_]*)/g)].map((entry) => entry[1]!);
}

/**
 * The brace-balanced body of `fn <name>(...)`, ignoring braces inside strings and comments, so
 * every assertion below is scoped to the owning Rust function and cannot match another one.
 */
function fnBody(source: string, name: string): string {
  const pattern = new RegExp(`\\bfn\\s+${escapeRegExp(name)}\\s*\\(`);
  const match = pattern.exec(source);
  expect(match, `fn ${name} not found in shortcuts.rs`).not.toBeNull();

  let index = source.indexOf("{", match!.index + match![0].length);
  expect(index, `fn ${name} has no body`).toBeGreaterThan(-1);
  const start = index + 1;
  let depth = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '"') {
      index += 1;
      while (index < source.length) {
        if (source[index] === "\\") index += 2;
        else if (source[index] === '"') break;
        else index += 1;
      }
    } else if (char === "/" && source[index + 1] === "/") {
      index = source.indexOf("\n", index);
      if (index === -1) break;
      continue;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index);
    }
    index += 1;
  }
  throw new Error(`fn ${name} body is unbalanced in shortcuts.rs`);
}

describe("GLOBAL_SHORTCUT_CATALOG parity with Rust shortcuts.rs", () => {
  it("lists exactly the same actions as enum ShortcutAction and ShortcutAction::ALL", () => {
    const variants = enumVariants(rust, "ShortcutAction");
    const catalogActions = variants.map(camelCase);
    expect([...catalogActions].sort()).toEqual([...GLOBAL_SHORTCUT_ACTIONS].sort());
    expect([...allVariants(rust)].sort()).toEqual([...variants].sort());
  });

  it("maps every action to its own wire key and deep link inside the owning Rust function", () => {
    const keyBody = fnBody(rust, "key");
    const deepLinkBody = fnBody(rust, "deep_link_url");
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const spec = GLOBAL_SHORTCUT_CATALOG[action];
      const variant = action.charAt(0).toUpperCase() + action.slice(1);
      expect(keyBody, `fn key arm for ${variant}`).toMatch(
        new RegExp(`ShortcutAction::${variant}\\s*=>\\s*"${escapeRegExp(spec.action)}"`),
      );
      expect(deepLinkBody, `fn deep_link_url arm for ${variant}`).toMatch(
        new RegExp(`ShortcutAction::${variant}\\s*=>\\s*"${escapeRegExp(spec.deepLink)}"`),
      );
    }
  });

  it("pins each per-OS default, destructuring order and openNotes absence to fn defaults", () => {
    const { newNote, toggleRecord, openNotes } = GLOBAL_SHORTCUT_CATALOG;
    expect(newNote.defaultAccelerator.mac).toBe("Cmd+Ctrl+N");
    expect(toggleRecord.defaultAccelerator.mac).toBe("Ctrl+Alt+D");
    expect(newNote.defaultAccelerator.other).toBe("Ctrl+Alt+N");
    expect(toggleRecord.defaultAccelerator.other).toBe("Alt+Shift+D");
    expect(openNotes.defaultAccelerator).toEqual({ mac: null, other: null });

    const body = fnBody(rust, "defaults");
    expect(body, "destructuring order of defaults").toMatch(
      /let\s*\(\s*new_note\s*,\s*toggle_record\s*\)\s*=\s*match\s+platform\b/,
    );

    const arm = (platform: string, first: string | null, second: string | null) =>
      new RegExp(
        `Platform::${platform}\\s*=>\\s*\\(\\s*"${escapeRegExp(first ?? "")}"\\s*,\\s*"${escapeRegExp(second ?? "")}"\\s*,?\\s*\\)`,
      );
    expect(body, "Platform::Mac default pair").toMatch(
      arm("Mac", newNote.defaultAccelerator.mac, toggleRecord.defaultAccelerator.mac),
    );
    expect(body, "Platform::Other default pair").toMatch(
      arm("Other", newNote.defaultAccelerator.other, toggleRecord.defaultAccelerator.other),
    );

    expect(body).toMatch(/new_note\s*:\s*Some\s*\(\s*new_note\s*\.\s*to_string\s*\(\s*\)\s*\)/);
    expect(body).toMatch(
      /toggle_record\s*:\s*Some\s*\(\s*toggle_record\s*\.\s*to_string\s*\(\s*\)\s*\)/,
    );
    expect(body).toMatch(/\bopen_notes\s*:\s*None\b/);
    expect(body).not.toMatch(/\bopen_notes\s*:\s*Some\b/);
  });
});

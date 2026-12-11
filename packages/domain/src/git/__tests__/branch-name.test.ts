import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BRANCH_TEMPLATE,
  MAX_BRANCH_LENGTH,
  formatBranchName,
  isValidGitRefName,
  resolveBranchType,
  slugify,
  validateBranchTemplate,
} from "../index";

/** `refs/heads/<name>` is valid to git; `git branch` additionally refuses `@` and a leading `-`. */
function gitAccepts(name: string): boolean {
  if (name === "@") return false;
  try {
    execFileSync("git", ["check-ref-format", `refs/heads/${name}`], { stdio: "ignore" });
    return !name.startsWith("-");
  } catch {
    return false;
  }
}

const base = { key: "RMK-12", title: "Sign in on desktop" };

describe("formatBranchName: golden cases", () => {
  it.each([
    [{ ...base }, "feat/rmk-12-sign-in-on-desktop"],
    [{ ...base, labelNames: ["Bug"] }, "fix/rmk-12-sign-in-on-desktop"],
    [
      { ...base, title: "Diseño de la página de inicio" },
      "feat/rmk-12-diseno-de-la-pagina-de-inicio",
    ],
    [
      { ...base, title: "Crème brûlée à la façon d'Zoë" },
      "feat/rmk-12-creme-brulee-a-la-facon-d-zoe",
    ],
    [{ ...base, title: "Straße ø æ" }, "feat/rmk-12-strasse-o-ae"],
    [{ ...base, title: "  Fix: crash!!  on  start...  " }, "feat/rmk-12-fix-crash-on-start"],
    [{ ...base, title: "!!! ???" }, "feat/rmk-12"],
    [{ ...base, title: "" }, "feat/rmk-12"],
    [{ ...base, title: "日本語のタイトル" }, "feat/rmk-12"],
    [{ ...base, typeOverride: "chore" }, "chore/rmk-12-sign-in-on-desktop"],
    [{ ...base, labelNames: ["bug"], typeOverride: "Docs" }, "docs/rmk-12-sign-in-on-desktop"],
    [{ ...base, template: "{KEY}-{slug}" }, "RMK-12-sign-in-on-desktop"],
    [{ ...base, template: "{team}/{key}/{slug}", teamKey: "WEB" }, "web/rmk-12/sign-in-on-desktop"],
    [{ ...base, template: "{type}/{key}_{slug}" }, "feat/rmk-12_sign-in-on-desktop"],
    [{ ...base, template: "{key}-{slug}", title: "" }, "rmk-12"],
    [{ ...base, template: "{team}/{key}-{slug}" }, "rmk-12-sign-in-on-desktop"],
    [{ ...base, template: "no-key-here" }, "feat/rmk-12-sign-in-on-desktop"],
    [{ ...base, template: "{type}/{key}-{slug}-{bogus}" }, "feat/rmk-12-sign-in-on-desktop"],
  ])("%j -> %s", (input, expected) => {
    expect(formatBranchName(input)).toBe(expected);
  });

  it("is deterministic and ignores label order", () => {
    const a = formatBranchName({ ...base, labelNames: ["perf", "docs", "Bug"] });
    const b = formatBranchName({ ...base, labelNames: ["Bug", "perf", "docs"] });
    expect(a).toBe(b);
    expect(a.startsWith("fix/")).toBe(true);
  });
});

describe("label to type", () => {
  it.each([
    [["bug"], "fix"],
    [["Fix"], "fix"],
    [["HOTFIX"], "fix"],
    [["docs"], "docs"],
    [["Documentation"], "docs"],
    [["chore"], "chore"],
    [["maintenance"], "chore"],
    [["refactor"], "refactor"],
    [["test"], "test"],
    [["Tests"], "test"],
    [["perf"], "perf"],
    [["Performance"], "perf"],
    [["feature", "ui"], "feat"],
    [[], "feat"],
    [[" bug "], "fix"],
    [["docs", "chore"], "docs"],
    [["perf", "test", "refactor"], "refactor"],
  ])("%j -> %s", (labels, type) => {
    expect(resolveBranchType(labels)).toBe(type);
  });

  it("an override beats the labels, an empty one does not", () => {
    expect(resolveBranchType(["bug"], "feat")).toBe("feat");
    expect(resolveBranchType(["bug"], "???")).toBe("fix");
    expect(resolveBranchType([], "x".repeat(50))).toHaveLength(20);
  });
});

describe("length cap", () => {
  const long = "Implement the very long synchronisation engine upgrade guard for every scope";

  it("caps at 72 characters, truncating the slug at a word boundary", () => {
    const name = formatBranchName({ ...base, title: long });
    expect(name.length).toBeLessThanOrEqual(MAX_BRANCH_LENGTH);
    expect(name.startsWith("feat/rmk-12-")).toBe(true);
    expect(name).toBe("feat/rmk-12-implement-the-very-long-synchronisation-engine-upgrade-guard");
    // The full slug continues with a whole word, so the cut is on a hyphen.
    expect("feat/rmk-12-" + slugify(long)).toContain(name + "-");
  });

  it("cuts a single long word at the budget", () => {
    const name = formatBranchName({ ...base, title: "x".repeat(200) });
    expect(name).toHaveLength(MAX_BRANCH_LENGTH);
    expect(name.startsWith("feat/rmk-12-xxx")).toBe(true);
  });

  it("never truncates {type}/{key}, even with a long key and type", () => {
    const name = formatBranchName({
      key: "ABCDE-1234567890",
      title: long,
      typeOverride: "refactor",
    });
    expect(name.startsWith("refactor/abcde-1234567890-")).toBe(true);
    expect(name.length).toBeLessThanOrEqual(MAX_BRANCH_LENGTH);
  });

  it("does not end with a separator after truncation", () => {
    for (let n = 1; n < 90; n++) {
      const name = formatBranchName({ ...base, title: "ab ".repeat(n) });
      expect(name).not.toMatch(/[-./]$/);
      expect(name.length).toBeLessThanOrEqual(MAX_BRANCH_LENGTH);
    }
  });

  it("exactly 72 characters fits untruncated", () => {
    const prefix = "feat/rmk-12-";
    const slug = "a".repeat(MAX_BRANCH_LENGTH - prefix.length);
    expect(formatBranchName({ ...base, title: slug })).toBe(prefix + slug);
  });
});

describe("git check-ref-format", () => {
  const titles = [
    "Sign in on desktop",
    "..hidden",
    "a..b",
    "foo.lock",
    "end with dot.",
    "@{ at brace",
    "back\\slash",
    "tab\tand\nnewline",
    "tilde~caret^colon:question?star*bracket[",
    "emoji 🚀 title",
    "-leading hyphen",
    "///",
    "ñandú",
    "x".repeat(300),
    "word ".repeat(60),
    "",
  ];
  const templates = [
    DEFAULT_BRANCH_TEMPLATE,
    "{KEY}-{slug}",
    "{team}/{type}/{key}-{slug}",
    "{key}.{slug}",
    "{key}{slug}",
    "{slug}-{key}",
  ];

  it("every output is accepted by real git", () => {
    for (const title of titles) {
      for (const template of templates) {
        const name = formatBranchName({ ...base, title, template, teamKey: "WEB" });
        expect(gitAccepts(name), name).toBe(true);
        expect(isValidGitRefName(name), name).toBe(true);
        expect(name.length).toBeLessThanOrEqual(MAX_BRANCH_LENGTH);
      }
    }
  });

  it("isValidGitRefName agrees with real git on edge cases", () => {
    const cases = [
      "feat/ok",
      "a..b",
      ".hidden",
      "a/.hidden",
      "x.lock",
      "a/x.lock/b",
      "end.",
      "a//b",
      "/lead",
      "trail/",
      "has space",
      "a~b",
      "a^b",
      "a:b",
      "a?b",
      "a*b",
      "a[b",
      "a\\b",
      "a@{b",
      "@",
      "a@b",
      "-dash",
    ];
    for (const name of cases) expect(isValidGitRefName(name), name).toBe(gitAccepts(name));
  });
});

describe("validateBranchTemplate", () => {
  it.each([
    "{type}/{key}-{slug}",
    "{KEY}-{slug}",
    "{team}/{key}",
    "{key}",
    "release/{type}-{key}-{slug}",
  ])("accepts %s", (template) => {
    expect(validateBranchTemplate(template)).toEqual({ ok: true });
  });

  it.each([
    ["{type}/{slug}", /\{key\}/],
    ["", /1 to/],
    ["{key}-{slug}-{slug}", /once/],
    ["{key}-{user}", /Unknown placeholder \{user\}/],
    ["{key} {slug}", /letters/],
    ["{key}..{slug}", /valid branch/],
    ["{key}{slug}", /separated/],
    ["{type}{key}", /separated/],
    ["x{key}-{slug}", /separated/],
    ["{key}5-{slug}", /separated/],
    ["{team}{KEY}-{slug}", /separated/],
    ["{key}~{slug}", /letters/],
    ["x".repeat(60) + "/{key}-{slug}", /room/],
    ["x".repeat(130) + "{key}", /1 to/],
  ])("rejects %j", (template, reason) => {
    const result = validateBranchTemplate(template);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(reason);
  });
});

describe("slugify", () => {
  it("lowercases, strips accents and collapses separators", () => {
    expect(slugify("Hello,  World!")).toBe("hello-world");
    expect(slugify("Ünïcödé")).toBe("unicode");
    expect(slugify("--a--b--")).toBe("a-b");
    expect(slugify("ｆｕｌｌｗｉｄｔｈ")).toBe("fullwidth");
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

const CONFIG_FILES = [
  "release-please-config.json",
  "release-please-cli-config.json",
  "release-please-web-config.json",
] as const;

type ReleasePleaseConfig = {
  "pull-request-title-pattern": string;
  packages: Record<string, { component?: string }>;
};

// Exact algorithm bundled in googleapis/release-please-action@v4.4.1
// (release-please 17.x): the non-global String.replace calls escape only the
// first bracket and the first pair of parentheses.
function generateMatchPattern(pullRequestTitlePattern: string, componentNoSpace = false): RegExp {
  return new RegExp(
    `^${pullRequestTitlePattern
      .replace("[", "\\[")
      .replace("]", "\\]")
      .replace("(", "\\(")
      .replace(")", "\\)")
      .replace("${scope}", "(\\((?<branch>[\\w-./]+)\\))?")
      .replace(
        "${component}",
        componentNoSpace ? "?(?<component>@?[\\w-./]*)?" : " ?(?<component>@?[\\w-./]*)?",
      )
      .replace("${version}", "v?(?<version>[0-9].*)")
      .replace("${branch}", "(?<branch>[\\w-./]+)?")}$`,
  );
}

type ParsedTitle = {
  version?: string;
  component?: string;
  branch?: string;
};

function parseTitle(title: string, pattern: string): ParsedTitle | undefined {
  const match = title.match(generateMatchPattern(pattern));
  if (!match?.groups) return undefined;
  return {
    version: match.groups["version"],
    component: match.groups["component"],
    branch: match.groups["branch"],
  };
}

function renderTitle(
  pattern: string,
  values: { version: string; component?: string; branch?: string },
): string {
  const scope = values.branch ? `(${values.branch})` : "";
  const component = values.component ? ` ${values.component}` : "";
  return pattern
    .replace("${scope}", scope)
    .replace("${component}", component)
    .replace("${version}", values.version)
    .replace("${branch}", values.branch ?? "")
    .trim();
}

function unescapedRegexMetacharacters(pattern: string): string[] {
  // Placeholders are replaced after release-please escapes brackets and parens.
  let text = pattern.replace(/\$\{(?:scope|component|version|branch)\}/g, "");
  // v4.4.1 escapes only the first "(" and the first ")".
  text = text.replace("(", "").replace(")", "");
  return [...text].filter((char) => /[\\^$.*+?()[\]{}|]/.test(char));
}

function loadConfig(file: (typeof CONFIG_FILES)[number]): ReleasePleaseConfig {
  return JSON.parse(readFileSync(join(ROOT, file), "utf8")) as ReleasePleaseConfig;
}

describe.each(CONFIG_FILES)("%s", (file) => {
  const config = loadConfig(file);
  const pattern = config["pull-request-title-pattern"];

  test("declares a version placeholder without unescaped regex metacharacters", () => {
    expect(pattern).toContain("${version}");
    expect(unescapedRegexMetacharacters(pattern)).toEqual([]);
  });

  test("rendered release PR titles round-trip to the exact version", () => {
    const version = "1.2.3";
    const packages = Object.entries(config.packages);

    for (const [path, pkg] of packages) {
      const component = pkg.component;
      if (pattern.includes("${component}")) {
        expect(component, `${path} needs a component for ${file}`).toBeDefined();
      }

      const title = renderTitle(pattern, { version, component });
      const parsed = parseTitle(title, pattern);

      expect(parsed, `${file} does not parse "${title}"`).toBeDefined();
      expect(parsed?.version).toBe(version);
      if (pattern.includes("${component}")) {
        expect(parsed?.component).toBe(component);
      }
    }
  });
});

describe("v4.4.1 generateMatchPattern regression", () => {
  test.each([
    [
      "unescaped plus in scope",
      "release(app+convex): deploy app.rumik.dev & Convex v${version}",
      "release(app+convex): deploy app.rumik.dev & Convex v1.2.3",
    ],
    [
      "second parenthesised group",
      "release(legacy-web): deploy apps/web v${version} (deprecated)",
      "release(legacy-web): deploy apps/web v1.2.3 (deprecated)",
    ],
  ])("rejects the old pattern with %s", (_name, pattern, title) => {
    expect(unescapedRegexMetacharacters(pattern).length).toBeGreaterThan(0);
    expect(parseTitle(title, pattern)).toBeUndefined();
  });
});

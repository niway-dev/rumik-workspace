import { describe, expect, it } from "vitest";
import { SHORTCUT_LIST } from "@rumik/domain/shortcuts";
import { SETTINGS } from "@rumik/web-ui";

/** The sources of the web app and of the components it shares with the desktop. */
const sources = import.meta.glob<string>(
  [
    "../../{components,routes}/**/*.tsx",
    "../../../../../packages/web-ui/src/components/rumik/**/*.tsx",
    "!**/*.test.tsx",
  ],
  { query: "?raw", import: "default", eager: true },
);

const known = new Set(SETTINGS.map((setting) => setting.id));

/** The ids a page writes out: `settingId="x"` and `settingText("x")`. */
const written = Object.entries(sources).flatMap(([file, source]) =>
  [...source.matchAll(/(?:settingId=|settingText\()"([^"]+)"/g)].map((match) => ({
    file,
    id: match[1]!,
  })),
);

describe("the settingIds pages render", () => {
  it("are all in the registry, so a search result can reach them", () => {
    // A glob that stopped matching would pass on an empty list.
    expect(written.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["people", "invitations", "github-account", "week-start"]),
    );
    expect(written.filter((entry) => !known.has(entry.id))).toEqual([]);
  });

  it("include one for every shortcut the Shortcuts page lists", () => {
    const listed = SHORTCUT_LIST.filter((spec) => spec.menu?.includes("web") === true);
    expect(listed.filter((spec) => !known.has(`shortcut-${spec.id}`))).toEqual([]);
  });
});

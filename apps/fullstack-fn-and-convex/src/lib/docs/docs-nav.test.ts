import { describe, expect, it } from "vitest";
import { docHref, docsLocationOf, docsPath, parseDocsSearch } from "./docs-nav";

describe("docs navigation", () => {
  it("reads the doc and tab from the search and defaults to the editor", () => {
    expect(parseDocsSearch({})).toEqual({ doc: undefined, tab: "editor" });
    expect(parseDocsSearch({ doc: "d1", tab: "table" })).toEqual({ doc: "d1", tab: "table" });
    expect(parseDocsSearch({ doc: "", tab: "other" })).toEqual({ doc: undefined, tab: "editor" });
  });

  it("builds and recognizes the two docs pages", () => {
    expect(docsPath("acme")).toBe("/w/acme/docs");
    expect(docsPath("acme", "WEB")).toBe("/w/acme/team/WEB/docs");
    expect(docsLocationOf("/w/acme/docs", "acme")).toEqual({});
    expect(docsLocationOf("/w/acme/docs/", "acme")).toEqual({});
    expect(docsLocationOf("/w/acme/team/WEB/docs", "acme")).toEqual({ teamKey: "WEB" });
    expect(docsLocationOf("/w/acme/team/WEB/issues", "acme")).toBeNull();
    expect(docsLocationOf("/w/acme/today", "acme")).toBeNull();
    expect(docsLocationOf("/w/other/docs", "acme")).toBeNull();
  });

  it("builds the URL of a document, in the workspace docs or a team's docs", () => {
    expect(docHref("acme", "d1")).toBe("/w/acme/docs?doc=d1&tab=editor");
    expect(docHref("acme", "d1", "WEB")).toBe("/w/acme/team/WEB/docs?doc=d1&tab=editor");
    expect(docHref("acme", "d/1", "WEB")).toBe("/w/acme/team/WEB/docs?doc=d%2F1&tab=editor");
  });
});

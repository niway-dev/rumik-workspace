import { describe, expect, it } from "vitest";
import { teamKeyOfPath } from "./workspace-commands";

describe("teamKeyOfPath", () => {
  it("reads the team key of a team page", () => {
    expect(teamKeyOfPath("/w/acme/team/COR/issues", "acme")).toBe("COR");
    expect(teamKeyOfPath("/w/acme/team/COR", "acme")).toBe("COR");
  });

  it("is undefined off a team page or in another workspace", () => {
    expect(teamKeyOfPath("/w/acme/docs", "acme")).toBeUndefined();
    expect(teamKeyOfPath("/w/other/team/COR/issues", "acme")).toBeUndefined();
    expect(teamKeyOfPath("/w/acme/team/", "acme")).toBeUndefined();
  });
});
